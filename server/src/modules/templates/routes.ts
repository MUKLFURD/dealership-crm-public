import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TemplatesService } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';
import { notFound } from '../../shared/errors.js';

const tplBody = z.object({ name: z.string().min(1).max(120), subject: z.string().max(200).default(''), body: z.string().min(1).max(20000) });

export function templatesRoutes(app: FastifyInstance, templates: TemplatesService, core: CoreService) {
  // Basic templates (admin)
  app.get('/api/basic-templates', async (req) => { requireAdmin(req); return { templates: await templates.list(null) }; });
  app.post('/api/basic-templates', async (req) => {
    const admin = requireAdmin(req);
    return { template: await templates.create(null, admin.id, parse(tplBody, req.body)) };
  });

  // Project templates
  app.get('/api/projects/:id/templates', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { templates: await templates.list(id) };
  });
  app.post('/api/projects/:id/templates', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { template: await templates.create(id, user.id, parse(tplBody, req.body)) };
  });

  app.post('/api/projects/:id/templates/restore-defaults', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    await core.audit(user.id, 'templates.restore', id);
    return { templates: await templates.restoreDefaults(id) };
  });

  // Edit / delete one template, project or basic
  const access = async (req: any) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const t = await templates.get(id);
    if (!t) throw notFound('Template not found');
    if (t.project_id === null) requireAdmin(req);
    else await core.assertProjectAccess(user, t.project_id);
    return { user, t };
  };
  app.patch('/api/templates/:id', async (req) => {
    const { user, t } = await access(req);
    return { template: await templates.update(t.id, user.id, parse(tplBody.partial(), req.body)) };
  });
  app.delete('/api/templates/:id', async (req) => {
    const { t } = await access(req);
    await templates.remove(t.id);
    return { ok: true };
  });

  // Signature
  app.get('/api/projects/:id/signature', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { signature: await templates.signature(id) };
  });
  app.put('/api/projects/:id/signature', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const { body } = parse(z.object({ body: z.string().max(5000) }), req.body);
    await templates.setSignature(id, user.id, body);
    return { signature: body };
  });
}
