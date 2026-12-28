import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { workspaceOf, type CoreService } from './service.js';
import { idParam, parse, requireAdmin, requireGeneral, requireUser, SESSION_COOKIE } from '../../shared/http.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { FailureLimiter } from '../../shared/ratelimit.js';
import { normalizeEmail } from '../../shared/phone.js';

const str = (n: number) => z.string().max(n).optional();
const projectBody = z.object({
  name: z.string().min(1).max(200), dealership: str(200), website: str(300), address: str(500),
  phone: str(40), street: str(200), city: str(100), region: str(100), postal_code: str(20), country: str(100),
  disclaimer: str(3000), ceo_name: str(200), airport: str(200),
});

export function coreRoutes(app: FastifyInstance, core: CoreService, opts: { secureCookies: boolean; publicUrl: string }) {
  // Slow down password guessing: 5 wrong passwords for one account, or 20 from one address, in 15 minutes.
  const perAccount = new FailureLimiter(5, 15 * 60_000);
  const perIp = new FailureLimiter(20, 15 * 60_000);

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(z.object({ email: z.string().max(200), password: z.string().max(200) }), req.body);
    const acctKey = normalizeEmail(body.email) ?? body.email.trim().toLowerCase();
    const wait = Math.max(perAccount.blockedFor(acctKey), perIp.blockedFor(req.ip));
    if (wait) {
      reply.header('retry-after', String(wait));
      return reply.code(429).send({ error: `Too many tries. Please wait ${Math.ceil(wait / 60)} minute(s) and try again.` });
    }
    const r = await core.login(body.email, body.password);
    if (!r) {
      perAccount.fail(acctKey);
      perIp.fail(req.ip);
      await core.audit(null, 'login.failed', acctKey, { ip: req.ip });
      return reply.code(401).send({ error: 'Wrong email or password' });
    }
    perAccount.reset(acctKey);
    reply.setCookie(SESSION_COOKIE, r.token, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: opts.secureCookies, maxAge: 14 * 86400,
    });
    await core.audit(r.user.id, 'login');
    return { user: r.user };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await core.logout(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const user = requireUser(req);
    const projects = await core.projectsFor(user);
    const workspace = await core.getWorkspace(workspaceOf(user));
    const last = await core.lastProject(user);
    return {
      user, projects: projects.map((p) => ({ id: p.id, name: p.name })),
      // the project they were in last, unless they are no longer in it
      lastProjectId: projects.find((p) => p.id === last)?.id ?? null,
      workspace: { id: workspace!.id, name: workspace!.name },
      // only the general admin can switch, and only they learn which other workspaces exist
      workspaces: user.general ? await core.workspacesWithProjects() : [],
    };
  });

  app.put('/api/me/last-project', async (req) => {
    const user = requireUser(req);
    const { projectId } = parse(z.object({ projectId: z.uuid() }), req.body);
    await core.assertProjectAccess(user, projectId);
    await core.rememberPlace(user.id, workspaceOf(user), projectId);
    return { ok: true };
  });

  // ---- workspaces (general admin) ----
  app.get('/api/workspaces', async (req) => {
    requireGeneral(req);
    return { workspaces: await core.workspaces() };
  });
  app.post('/api/workspaces', async (req) => {
    const user = requireGeneral(req);
    const body = parse(z.object({
      name: z.string().max(100),
      admin: z.object({ name: z.string().trim().min(1, 'Name is required'), email: z.string(), password: z.string().min(10) }).optional(),
    }), req.body);
    const workspace = await core.createWorkspace(body.name, body.admin);
    await core.audit(user.id, 'workspace.create', workspace.id, { name: workspace.name });
    return { workspace };
  });
  app.patch('/api/workspaces/:id', async (req) => {
    const user = requireGeneral(req);
    const { id } = parse(idParam, req.params);
    const workspace = await core.renameWorkspace(id, parse(z.object({ name: z.string().max(100) }), req.body).name);
    await core.audit(user.id, 'workspace.rename', id, { name: workspace.name });
    return { workspace };
  });
  app.delete('/api/workspaces/:id', async (req) => {
    const user = requireGeneral(req);
    const { id } = parse(idParam, req.params);
    if (id === user.workspace_id) throw badRequest('Open another workspace first, then delete this one');
    await core.deleteWorkspace(id);
    await core.audit(user.id, 'workspace.delete', id);
    return { ok: true };
  });
  app.post('/api/workspaces/:id/open', async (req) => {
    const user = requireGeneral(req);
    const { id } = parse(idParam, req.params);
    const { projectId } = parse(z.object({ projectId: z.uuid().optional() }), req.body ?? {});
    if (projectId) await core.assertProjectAccess({ ...user, workspace_id: id }, projectId);
    const workspace = await core.openWorkspace(req.cookies[SESSION_COOKIE]!, id);
    await core.rememberPlace(user.id, id, projectId ?? null);
    return { workspace };
  });

  // ---- users (admin) ----
  app.get('/api/users', async (req) => {
    const admin = requireAdmin(req);
    return { users: await core.listUsers(workspaceOf(admin), admin.general) };
  });

  app.post('/api/users', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(z.object({
      email: z.string(), name: z.string().min(1), password: z.string().min(10), role: z.enum(['admin', 'user']),
      projectIds: z.array(z.uuid()).optional(),
    }), req.body);
    for (const pid of body.projectIds ?? []) await core.assertProjectAccess(admin, pid);
    const user = await core.createUser({ ...body, workspaceId: workspaceOf(admin) });
    for (const pid of body.projectIds ?? []) await core.addMember(pid, user.id);
    await core.audit(admin.id, 'user.create', user.id);
    return { user };
  });

  app.patch('/api/users/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({
      name: z.string().min(1).optional(), title: z.string().max(100).optional(), role: z.enum(['admin', 'user']).optional(),
      active: z.boolean().optional(), password: z.string().min(10).optional(),
    }), req.body);
    const target = await core.managedUser(admin, id);
    if (target.general && ((body.role && body.role !== 'admin') || body.active === false)) throw badRequest('The general admin cannot be turned off');
    if (target.ai && (body.role || body.password)) throw badRequest('An AI agent cannot log in, so it has no role or password');
    const user = await core.updateUser(id, body);
    await core.audit(admin.id, 'user.update', id, { ...body, password: body.password ? '***' : undefined });
    return { user };
  });

  // ---- projects ----
  app.get('/api/projects', async (req) => {
    const user = requireUser(req);
    const projects = await core.projectsFor(user);
    return {
      projects: projects.map((p) => ({
        ...p,
        intake_url: `${opts.publicUrl}/api/intake/${p.intake_token}`,
      })),
    };
  });

  app.post('/api/projects', async (req) => {
    const user = requireUser(req);
    const body = parse(projectBody, req.body);
    const project = await core.createProject(user, body);
    await core.audit(user.id, 'project.create', project.id);
    return { project };
  });

  app.get('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const project = await core.getProject(id);
    if (!project) throw notFound();
    return {
      project: { ...project, intake_url: `${opts.publicUrl}/api/intake/${project.intake_token}` },
      members: await core.members(id),
    };
  });

  app.patch('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const project = await core.updateProject(id, parse(projectBody.partial(), req.body));
    return { project };
  });

  app.delete('/api/projects/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(admin, id);
    await core.deleteProject(id);
    await core.audit(admin.id, 'project.delete', id);
    return { ok: true };
  });

  app.put('/api/projects/:id/members/:userId', async (req) => {
    const admin = requireAdmin(req);
    const p = parse(z.object({ id: z.uuid(), userId: z.uuid() }), req.params);
    const body = parse(z.object({ inRotation: z.boolean().default(true) }), req.body ?? {});
    await core.assertProjectAccess(admin, p.id);
    await core.managedUser(admin, p.userId);
    await core.addMember(p.id, p.userId, body.inRotation);
    await core.audit(admin.id, 'project.member.add', p.id, { userId: p.userId });
    return { members: await core.members(p.id) };
  });

  app.delete('/api/projects/:id/members/:userId', async (req) => {
    const admin = requireAdmin(req);
    const p = parse(z.object({ id: z.uuid(), userId: z.uuid() }), req.params);
    await core.assertProjectAccess(admin, p.id);
    await core.removeMember(p.id, p.userId);
    await core.audit(admin.id, 'project.member.remove', p.id, { userId: p.userId });
    return { members: await core.members(p.id) };
  });
}
