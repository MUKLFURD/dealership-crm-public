import argon2 from 'argon2';
import { createHash } from 'node:crypto';
import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import { randomToken } from '../../shared/crypto.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { normalizeEmail } from '../../shared/phone.js';

export type Role = 'admin' | 'user';
export interface User { id: string; email: string; name: string; title: string; role: Role; active: boolean }
export interface Project {
  id: string; name: string; dealership: string; website: string; address: string;
  phone: string; street: string; city: string; region: string; postal_code: string; country: string; disclaimer: string;
  intake_token: string; created_at: Date;
}

const SESSION_DAYS = 14;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

/** Core: users, logins, projects and who belongs to which project. */
export class CoreService {
  constructor(private sql: Sql, private events: EventBus) {}

  // ---- users ----
  async createUser(input: { email: string; name: string; password: string; role: Role }): Promise<User> {
    const email = normalizeEmail(input.email);
    if (!email) throw badRequest('Invalid email');
    if (input.password.length < 10) throw badRequest('Password must be at least 10 characters');
    const hash = await argon2.hash(input.password);
    const exists = await this.sql`select 1 from users where email = ${email}`;
    if (exists.length) throw badRequest('That email is already used');
    const [u] = await this.sql<User[]>`
      insert into users (email, name, password_hash, role)
      values (${email}, ${input.name.trim()}, ${hash}, ${input.role})
      returning id, email, name, title, role, active`;
    return u;
  }

  async listUsers(): Promise<User[]> {
    return this.sql<User[]>`select id, email, name, title, role, active from users order by name`;
  }

  async getUser(id: string): Promise<User | null> {
    const [u] = await this.sql<User[]>`select id, email, name, title, role, active from users where id = ${id}`;
    return u ?? null;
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
      where id = ${id} returning id, email, name, title, role, active`;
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
      select id, email, name, title, role, active, password_hash from users where email = ${email}`;
    if (!row || !row.active || !(await argon2.verify(row.password_hash, password))) return null;
    const token = randomToken();
    await this.sql`insert into sessions (token_hash, user_id, expires_at)
      values (${hashToken(token)}, ${row.id}, now() + ${SESSION_DAYS + ' days'}::interval)`;
    const { password_hash: _, ...user } = row;
    return { token, user };
  }

  async userForToken(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const [u] = await this.sql<User[]>`
      select u.id, u.email, u.name, u.title, u.role, u.active from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hashToken(token)} and s.expires_at > now() and u.active`;
    return u ?? null;
  }

  async logout(token: string): Promise<void> {
    await this.sql`delete from sessions where token_hash = ${hashToken(token)}`;
  }

  // ---- projects ----
  async createProject(by: User, input: ProjectInput & { name: string }) {
    if (!input.name.trim()) throw badRequest('Project name is required');
    const parts = withAddress(input);
    const [p] = await this.sql<Project[]>`
      insert into projects (name, intake_token, created_by) values (${input.name.trim()}, ${randomToken(18)}, ${by.id})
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

  /** Admins see every project; users see the projects they belong to. */
  async projectsFor(user: User): Promise<Project[]> {
    if (user.role === 'admin') return this.sql<Project[]>`select * from projects order by name`;
    return this.sql<Project[]>`
      select p.* from projects p join project_members m on m.project_id = p.id
      where m.user_id = ${user.id} order by p.name`;
  }

  async projectIdsFor(user: User): Promise<string[] | 'all'> {
    if (user.role === 'admin') return 'all';
    const rows = await this.sql<{ project_id: string }[]>`
      select project_id from project_members where user_id = ${user.id}`;
    return rows.map((r) => r.project_id);
  }

  async canAccessProject(user: User, projectId: string): Promise<boolean> {
    if (user.role === 'admin') return (await this.getProject(projectId)) !== null;
    const r = await this.sql`select 1 from project_members where project_id = ${projectId} and user_id = ${user.id}`;
    return r.length > 0;
  }

  async assertProjectAccess(user: User, projectId: string): Promise<void> {
    if (!(await this.canAccessProject(user, projectId))) throw forbidden('You are not in this project');
  }

  async members(projectId: string) {
    return this.sql<{ id: string; name: string; email: string; in_rotation: boolean }[]>`
      select u.id, u.name, u.email, m.in_rotation from project_members m join users u on u.id = m.user_id
      where m.project_id = ${projectId} order by u.name`;
  }

  /** Active members who take new leads, in a stable order for round robin. */
  async rotationMembers(projectId: string): Promise<string[]> {
    const rows = await this.sql<{ id: string }[]>`
      select u.id from project_members m join users u on u.id = m.user_id
      where m.project_id = ${projectId} and m.in_rotation and u.active order by m.added_at, u.id`;
    return rows.map((r) => r.id);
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
  async getSetting<T>(key: string): Promise<T | null> {
    const [r] = await this.sql<{ value: T }[]>`select value from crm_settings where key = ${key}`;
    return r?.value ?? null;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await this.sql`insert into crm_settings (key, value) values (${key}, ${this.sql.json(value as any)})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  }

  async audit(userId: string | null, action: string, target = '', detail: Record<string, unknown> = {}) {
    await this.sql`insert into audit_log (user_id, action, target, detail)
      values (${userId}, ${action}, ${target}, ${this.sql.json(detail as any)})`;
  }
}

export const PROJECT_FIELDS = ['name', 'dealership', 'website', 'phone', 'street', 'city', 'region', 'postal_code', 'country', 'disclaimer', 'address'] as const;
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
