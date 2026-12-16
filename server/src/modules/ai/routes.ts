import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiService } from './service.js';
import type { CoreService } from '../core/service.js';
import type { TemplatesService } from '../templates/service.js';
import type { LeadsService } from '../leads/service.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';

export function aiRoutes(app: FastifyInstance, ai: AiService, core: CoreService, templates: TemplatesService, leads: LeadsService) {
  app.get('/api/admin/ai', async (req) => { requireAdmin(req); return { settings: await ai.publicSettings() }; });
  app.put('/api/admin/ai', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(z.object({
      provider: z.enum(['claude', 'openai', 'custom']), model: z.string().max(200).optional(),
      apiKey: z.string().max(1000).optional(), baseUrl: z.string().max(500).optional(),
    }), req.body);
    const settings = await ai.saveSettings(body);
    await core.audit(admin.id, 'ai.settings', '', { provider: body.provider, model: settings.model, baseUrl: settings.base_url, keyChanged: !!body.apiKey });
    return { settings };
  });

  /** Writes a sample draft without saving or sending anything, to check the AI settings work. */
  app.post('/api/admin/ai/test', async (req) => {
    requireAdmin(req);
    return ai.testProvider();
  });

  // Global AI instructions: every user can read and change them.
  app.get('/api/ai/global-instructions', async (req) => {
    requireUser(req);
    return { instructions: await ai.globalInstructions() };
  });
  app.put('/api/ai/global-instructions', async (req) => {
    const user = requireUser(req);
    const { instructions } = parse(z.object({ instructions: z.string().max(20000) }), req.body);
    await core.audit(user.id, 'ai.global_instructions', '');
    return { instructions: await ai.saveGlobalInstructions(instructions) };
  });

  app.get('/api/admin/default-variables', async (req) => { requireAdmin(req); return ai.defaultVariablesView(); });
  app.put('/api/admin/default-variables', async (req) => {
    const admin = requireAdmin(req);
    const { values } = parse(z.object({ values: z.record(z.string(), z.string().max(5000)) }), req.body);
    await core.audit(admin.id, 'ai.default_variables', '');
    return ai.saveDefaultVariables(values);
  });

  app.get('/api/projects/:id/variables', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return ai.variables(id);
  });
  app.put('/api/projects/:id/variables', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const { values } = parse(z.object({ values: z.record(z.string(), z.string().max(5000)) }), req.body);
    return ai.saveVariables(id, values);
  });

  app.get('/api/projects/:id/ai-guide', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { guide: await ai.guide(id) };
  });
  app.put('/api/projects/:id/ai-guide', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const body = parse(z.object({
      guide: z.string().max(20000).optional(), auto_first_draft: z.boolean().optional(), auto_reply_draft: z.boolean().optional(),
    }), req.body);
    return { guide: await ai.saveGuide(id, user.id, body) };
  });

  app.get('/api/leads/:id/drafts', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    return { drafts: await ai.listForLead(id), signature: await templates.signature(lead.project_id) };
  });
  app.post('/api/leads/:id/drafts', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ kind: z.enum(['first', 'reply']).optional(), instructions: z.string().max(2000).optional() }), req.body ?? {});
    return { draft: await ai.requestDraft(user, id, body) };
  });
  app.patch('/api/drafts/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ subject: z.string().max(300).optional(), body: z.string().max(50000).optional(),
      photo_ids: z.array(z.uuid()).max(30).optional() }), req.body);
    return { draft: await ai.edit(user, id, body) };
  });
  app.post('/api/drafts/:id/send', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ subject: z.string().max(300).optional(), body: z.string().max(50000).optional() }), req.body ?? {});
    return { email: await ai.send(user, id, body) };
  });
  app.delete('/api/drafts/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await ai.discard(user, id);
    return { ok: true };
  });
}
