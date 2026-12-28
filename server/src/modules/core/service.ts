import argon2 from 'argon2';
import { createHash } from 'node:crypto';
import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import { randomToken } from '../../shared/crypto.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { normalizeEmail } from '../../shared/phone.js';

export type Role = 'admin' | 'user';
export interface User { id: string; email: string; name: string; title: string; role: Role; active: boolean;
  /** The admin over every workspace. They work in one at a time and can switch. */
  general: boolean;
  /** An AI phone agent (see phone/agents.ts). It is in projects like anyone else, but never logs in. */
  ai: boolean;
  /**
   * The workspace this person is in. On a logged-in general admin it is the one they have open;
   * on a general admin read from the database it is null.
   */
  workspace_id: string | null;
}
export interface Workspace { id: string; name: string; created_at: Date }
export interface Project {
  id: string; workspace_id: string; name: string; dealership: string; website: string; address: string;
  phone: string; street: string; city: string; region: string; postal_code: string; country: string; disclaimer: string;
  ceo_name: string; airport: string;
  intake_token: string; created_at: Date;
}

/** The workspace a logged-in person is working in. */
export function workspaceOf(user: Pick<User, 'workspace_id'>): string {
  if (!user.workspace_id) throw forbidden('No workspace is open');
  return user.workspace_id;
}

const SESSION_DAYS = 14;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

/** Core: workspaces, users, logins, projects and who belongs to which project. */
export class CoreService {
  constructor(private sql: Sql, private events: EventBus) {}

  // ---- users ----
  /** A member of one workspace, or (workspaceId null, admins only) the general admin over all of them. */
  async createUser(input: { email: string; name: string; password: string; role: Role; workspaceId: string | null }): Promise<User> {
    const general = input.workspaceId === null;
    if (general && input.role !== 'admin') throw badRequest('Pick a workspace for this person');
    const email = normalizeEmail(input.email);
    if (!email) throw badRequest('Invalid email');
    if (input.password.length < 10) throw badRequest('Password must be at least 10 characters');
    const hash = await argon2.hash(input.password);
    const exists = await this.sql`select 1 from users where email = ${email}`;
    if (exists.length) throw badRequest('That email is already used');
    const [u] = await this.sql<User[]>`
      insert into users (email, name, password_hash, role, general, workspace_id)
      values (${email}, ${input.name.trim()}, ${hash}, ${input.role}, ${general}, ${input.workspaceId})
      returning id, email, name, title, role, active, general, ai, workspace_id`;
    return u;
  }

  /** An AI phone agent. It starts turned off, and has no email or password anyone could log in with. */
  async createAiUser(name: string, workspaceId: string): Promise<User> {
    const [u] = await this.sql<User[]>`
      insert into users (email, name, password_hash, role, ai, active, workspace_id)
      values (${`agent-${randomToken(12).toLowerCase()}@ai.invalid`}, ${name.trim()}, '', 'user', true, false, ${workspaceId})
      returning id, email, name, title, role, active, general, ai, workspace_id`;
    return u;
  }

  /** The members of one workspace. withGeneral adds the general admin, who can work in all of them. */
  async listUsers(workspaceId: string, withGeneral = false): Promise<User[]> {
    return this.sql<User[]>`select id, email, name, title, role, active, general, ai, workspace_id from users
      where workspace_id = ${workspaceId} ${withGeneral ? this.sql`or general` : this.sql``} order by name`;
  }

  async getUser(id: string): Promise<User | null> {
    const [u] = await this.sql<User[]>`select id, email, name, title, role, active, general, ai, workspace_id from users where id = ${id}`;
    return u ?? null;
  }

  /**
   * Someone this admin may manage: a member of the workspace they are in, or the general admin's own account.
   * Anyone else is "not found", so workspaces can't see each other's people.
   */
  async managedUser(admin: User, id: string): Promise<User> {
    const u = await this.getUser(id);
    if (!u || !(u.general ? admin.id === u.id : u.workspace_id === workspaceOf(admin))) throw notFound('User not found');
    return u;
  }

  async updateUser(id: string, patch: { name?: string; title?: string; role?: Role; active?: boolean; password?: string }) {
    const hash = patch.password ? await argon2.hash(patch.password) : null;
    const [u] = await this.sql<User[]>`
      update users set
        name = coalesce(${patch.name ?? null}, name),
        title = coalesce(${patch.title ?? null}, title),
        role = coalesce(${patch.role ?? null}, role),
        active = coalesce(${patch.active ?? null}, active),
        password_hash = coalesce(${hash}, password_hash)
      where id = ${id} returning id, email, name, title, role, active, general, ai, workspace_id`;
    if (!u) throw notFound('User not found');
    if (patch.active === false || hash) await this.sql`delete from sessions where user_id = ${id}`;
    return u;
  }

  /** Deletes the user. Callers reassign the user's open leads first (see assignment). */
  async deleteUser(id: string): Promise<void> {
    await this.sql`delete from users where id = ${id}`;
  }

  async countUsers(): Promise<number> {
    const [r] = await this.sql<{ n: number }[]>`select count(*)::int as n from users`;
    return r.n;
  }

  // ---- login ----
  async login(emailIn: string, password: string): Promise<{ token: string; user: User } | null> {
    const email = normalizeEmail(emailIn);
    if (!email) return null;
    const [row] = await this.sql<(User & { password_hash: string })[]>`
      select id, email, name, title, role, active, general, ai, workspace_id, password_hash from users where email = ${email}`;
    if (!row || !row.active || row.ai || !(await argon2.verify(row.password_hash, password))) return null;
    const token = randomToken();
    // the general admin starts in the workspace they were in last
    await this.sql`insert into sessions (token_hash, user_id, expires_at, workspace_id)
      values (${hashToken(token)}, ${row.id}, now() + ${SESSION_DAYS + ' days'}::interval,
        ${row.general ? this.sql`(select workspace_id from user_last_project where user_id = ${row.id} order by used_at desc limit 1)` : null})`;
    const { password_hash: _, ...user } = row;
    return { token, user };
  }

  async userForToken(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const [u] = await this.sql<User[]>`
      select u.id, u.email, u.name, u.title, u.role, u.active, u.general, u.ai,
        coalesce(u.workspace_id, s.workspace_id, (select id from workspaces order by created_at, id limit 1)) as workspace_id
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hashToken(token)} and s.expires_at > now() and u.active`;
    return u ?? null;
  }

  async logout(token: string): Promise<void> {
    await this.sql`delete from sessions where token_hash = ${hashToken(token)}`;
  }

  // ---- workspaces (general admin) ----
  async workspaces(): Promise<(Workspace & { projects: number; members: number; admins: string[] })[]> {
    return this.sql`select w.id, w.name, w.created_at,
        (select count(*)::int from projects p where p.workspace_id = w.id) as projects,
        (select count(*)::int from users u where u.workspace_id = w.id) as members,
        (select coalesce(array_agg(u.name order by u.name), '{}') from users u where u.workspace_id = w.id and u.role = 'admin') as admins
      from workspaces w order by w.created_at, w.id`;
  }

  /** Every workspace with its projects, for the general admin's one list of both. */
  async workspacesWithProjects(): Promise<{ id: string; name: string; projects: { id: string; name: string }[] }[]> {
    return this.sql`select w.id, w.name,
        coalesce((select json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name) from projects p where p.workspace_id = w.id), '[]') as projects
      from workspaces w order by w.created_at, w.id`;
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const [w] = await this.sql<Workspace[]>`select * from workspaces where id = ${id}`;
    return w ?? null;
  }

  private async freeWorkspaceName(nameIn: string, exceptId: string | null = null): Promise<string> {
    const name = nameIn.trim();
    if (!name) throw badRequest('Workspace name is required');
    const taken = await this.sql`select 1 from workspaces where lower(name) = lower(${name}) and id is distinct from ${exceptId}::uuid`;
    if (taken.length) throw badRequest('There is already a workspace with that name');
    return name;
  }

  /** A new, empty workspace, optionally with its first local admin. */
  async createWorkspace(nameIn: string, admin?: { name: string; email: string; password: string }): Promise<Workspace> {
    const name = await this.freeWorkspaceName(nameIn);
    const [w] = await this.sql<Workspace[]>`insert into workspaces (name) values (${name}) returning *`;
    if (admin) {
      try {
        await this.createUser({ ...admin, role: 'admin', workspaceId: w.id });
      } catch (e) {
        await this.sql`delete from workspaces where id = ${w.id}`;
        throw e;
      }
    }
    await this.events.emit('workspace.created', { workspaceId: w.id });
    return w;
  }

  async renameWorkspace(id: string, nameIn: string): Promise<Workspace> {
    const name = await this.freeWorkspaceName(nameIn, id);
    const [w] = await this.sql<Workspace[]>`update workspaces set name = ${name} where id = ${id} returning *`;
    if (!w) throw notFound('Workspace not found');
    return w;
  }

  /** Only an empty workspace can be deleted: the database refuses while it has projects, members or library cars. */
  async deleteWorkspace(id: string): Promise<void> {
    if (!(await this.getWorkspace(id))) throw notFound('Workspace not found');
    try {
      await this.sql`delete from workspaces where id = ${id}`;
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw badRequest('This workspace still has projects, members or cars in its library. Delete those first.');
      throw e;
    }
  }

  /** The general admin opens another workspace. It stays open for this login. */
  async openWorkspace(token: string, id: string): Promise<Workspace> {
    const w = await this.getWorkspace(id);
    if (!w) throw notFound('Workspace not found');
    await this.sql`update sessions set workspace_id = ${id} where token_hash = ${hashToken(token)}`;
    return w;
  }

  // ---- the project each person was in last ----
  /** Null when nothing is remembered in the workspace they are in, or that project was deleted. */
  async lastProject(user: User): Promise<string | null> {
    const [r] = await this.sql<{ project_id: string | null }[]>`
      select project_id from user_last_project where user_id = ${user.id} and workspace_id = ${workspaceOf(user)}`;
    return r?.project_id ?? null;
  }

  /** Without a project it only notes the workspace, and the project remembered there stays. */
  async rememberPlace(userId: string, workspaceId: string, projectId: string | null): Promise<void> {
    await this.sql`insert into user_last_project (user_id, workspace_id, project_id) values (${userId}, ${workspaceId}, ${projectId})
      on conflict (user_id, workspace_id) do update set
        project_id = coalesce(excluded.project_id, user_last_project.project_id), used_at = now()`;
  }

  // ---- projects ----
  async createProject(by: User, input: ProjectInput & { name: string }) {
    if (!input.name.trim()) throw badRequest('Project name is required');
    const parts = withAddress(input);
    const [p] = await this.sql<Project[]>`
      insert into projects (workspace_id, name, intake_token, created_by) values (${workspaceOf(by)}, ${input.name.trim()}, ${randomToken(18)}, ${by.id})
      returning *`;
    const [full] = await this.sql<Project[]>`update projects set ${this.sql(parts as Record<string, string>)} where id = ${p.id} returning *`;
    await this.sql`insert into project_members (project_id, user_id) values (${p.id}, ${by.id})`;
    await this.events.emit('project.created', { projectId: p.id, ownerId: by.id });
    return full;
  }

  async updateProject(id: string, patch: ProjectInput) {
    const cur = await this.getProject(id);
    if (!cur) throw notFound('Project not found');
    const parts = withAddress(patch, cur);
    if (!Object.keys(parts).length) return cur;
    const [p] = await this.sql<Project[]>`update projects set ${this.sql(parts as Record<string, string>)} where id = ${id} returning *`;
    return p;
  }

  async deleteProject(id: string): Promise<void> {
    await this.events.emit('project.deleted', { projectId: id });
    await this.sql`delete from projects where id = ${id}`;
  }

  async getProject(id: string): Promise<Project | null> {
    const [p] = await this.sql<Project[]>`select * from projects where id = ${id}`;
    return p ?? null;
  }

  async projectByIntakeToken(token: string): Promise<Project | null> {
    const [p] = await this.sql<Project[]>`select * from projects where intake_token = ${token}`;
    return p ?? null;
  }

  /** Admins see every project in the workspace they are in; users see the projects they belong to. */
  async projectsFor(user: User): Promise<Project[]> {
    if (user.role === 'admin') return this.sql<Project[]>`select * from projects where workspace_id = ${workspaceOf(user)} order by name`;
    return this.sql<Project[]>`
      select p.* from projects p join project_members m on m.project_id = p.id
      where m.user_id = ${user.id} and p.workspace_id = ${workspaceOf(user)} order by p.name`;
  }

  async projectIdsFor(user: User): Promise<string[]> {
    return (await this.projectsFor(user)).map((p) => p.id);
  }

  async canAccessProject(user: User, projectId: string): Promise<boolean> {
    const project = await this.getProject(projectId);
    if (!project || project.workspace_id !== user.workspace_id) return false;
    if (user.role === 'admin') return true;
    const r = await this.sql`select 1 from project_members where project_id = ${projectId} and user_id = ${user.id}`;
    return r.length > 0;
  }

  async assertProjectAccess(user: User, projectId: string): Promise<void> {
    if (!(await this.canAccessProject(user, projectId))) throw forbidden('You are not in this project');
  }

  async members(projectId: string) {
    return this.sql<{ id: string; name: string; email: string; ai: boolean; in_rotation: boolean }[]>`
      select u.id, u.name, u.email, u.ai, m.in_rotation from project_members m join users u on u.id = m.user_id
      where m.project_id = ${projectId} order by u.name`;
  }

  async addMember(projectId: string, userId: string, inRotation = true) {
    await this.sql`insert into project_members (project_id, user_id, in_rotation)
      values (${projectId}, ${userId}, ${inRotation})
      on conflict (project_id, user_id) do update set in_rotation = excluded.in_rotation`;
  }

  async removeMember(projectId: string, userId: string) {
    await this.sql`delete from project_members where project_id = ${projectId} and user_id = ${userId}`;
  }

  async projectsOfUser(userId: string): Promise<string[]> {
    const rows = await this.sql<{ project_id: string }[]>`select project_id from project_members where user_id = ${userId}`;
    return rows.map((r) => r.project_id);
  }

  // ---- settings & audit ----
  /** A setting of one workspace, such as its AI key. */
  async getWorkspaceSetting<T>(workspaceId: string, key: string): Promise<T | null> {
    const [r] = await this.sql<{ value: T }[]>`select value from workspace_settings where workspace_id = ${workspaceId} and key = ${key}`;
    return r?.value ?? null;
  }

  async setWorkspaceSetting(workspaceId: string, key: string, value: unknown): Promise<void> {
    await this.sql`insert into workspace_settings (workspace_id, key, value) values (${workspaceId}, ${key}, ${this.sql.json(value as any)})
      on conflict (workspace_id, key) do update set value = excluded.value, updated_at = now()`;
  }

  async audit(userId: string | null, action: string, target = '', detail: Record<string, unknown> = {}) {
    await this.sql`insert into audit_log (user_id, action, target, detail)
      values (${userId}, ${action}, ${target}, ${this.sql.json(detail as any)})`;
  }
}

export const PROJECT_FIELDS = ['name', 'dealership', 'website', 'phone', 'street', 'city', 'region', 'postal_code', 'country', 'disclaimer', 'ceo_name', 'airport', 'address'] as const;
export type ProjectInput = Partial<Record<(typeof PROJECT_FIELDS)[number], string>>;

/** Only the given fields; when an address part changes, the one-line address follows it. */
function withAddress(input: ProjectInput, cur?: Project): ProjectInput {
  const out: ProjectInput = {};
  for (const f of PROJECT_FIELDS) if (input[f] !== undefined) out[f] = f === 'name' ? input[f]!.trim() : input[f];
  if (out.name === '') delete out.name;
  const parts = ['street', 'city', 'region', 'postal_code'] as const;
  if (parts.some((k) => out[k] !== undefined)) {
    const v = (k: (typeof parts)[number]) => (out[k] ?? cur?.[k] ?? '').trim();
    const cityLine = [v('city'), [v('region'), v('postal_code')].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    out.address = [v('street'), cityLine].filter(Boolean).join(', ');
  }
  return out;
}
