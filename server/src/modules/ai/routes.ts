import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { POLICY_FIELDS, type AiService } from './service.js';
import { workspaceOf, type CoreService } from '../core/service.js';
import type { TemplatesService } from '../templates/service.js';
import type { LeadsService } from '../leads/service.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';

export function aiRoutes(app: FastifyInstance, ai: AiService, core: CoreService, templates: TemplatesService, leads: LeadsService) {
  app.get('/api/admin/ai', async (req) => ({ settings: await ai.publicSettings(workspaceOf(requireAdmin(req))) }));
  app.put('/api/admin/ai', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(z.object({
      provider: z.enum(['claude', 'openai', 'custom']), model: z.string().max(200).optional(),
      apiKey: z.string().max(1000).optional(), baseUrl: z.string().max(500).optional(),
    }), req.body);
    const settings = await ai.saveSettings(workspaceOf(admin), body);
    await core.audit(admin.id, 'ai.settings', '', { provider: body.provider, model: settings.model, baseUrl: settings.base_url, keyChanged: !!body.apiKey });
    return { settings };
  });

  /** Writes a sample draft without saving or sending anything, to check the AI settings work. */
  app.post('/api/admin/ai/test', async (req) => {
    return ai.testProvider(workspaceOf(requireAdmin(req)));
  });

  // Global AI instructions, for every project in the workspace: everyone can read them; only admins change them.
  app.get('/api/ai/global-instructions', async (req) => {
    return { instructions: await ai.globalInstructions(workspaceOf(requireUser(req))) };
  });
  app.put('/api/ai/global-instructions', async (req) => {
    const user = requireAdmin(req);
    const { instructions } = parse(z.object({ instructions: z.string().max(20000) }), req.body);
    await core.audit(user.id, 'ai.global_instructions', '');
    return { instructions: await ai.saveGlobalInstructions(workspaceOf(user), instructions) };
  });

  /** The {{variables}} the CRM fills in by itself, for the help lists next to templates and instructions. */
  app.get('/api/ai/variables', async (req) => { requireUser(req); return ai.variableList(); });

  // Policies used by [bracket] variables and given to the AI.
  app.get('/api/projects/:id/policies', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { policies: await ai.policies(id) };
  });
  app.put('/api/projects/:id/policies', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const body = parse(z.object(Object.fromEntries(POLICY_FIELDS.map((f) => [f, z.string().max(5000).optional()]))), req.body);
    return { policies: await ai.savePolicies(id, body) };
  });

  // Signature: one of 4 ready-made styles (each with editable lines), or custom text or HTML.
  app.get('/api/projects/:id/signature', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return ai.signatureOptions(id, user);
  });
  app.put('/api/projects/:id/signature', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const { style, body, edits, html_body, custom_format } = parse(z.object({ style: z.string().max(20), body: z.string().max(5000).default(''),
      edits: z.record(z.string(), z.string().max(5000)).optional(), html_body: z.string().max(50000).optional(),
      custom_format: z.enum(['text', 'html']).optional() }), req.body);
    return ai.saveSignature(id, user, style, body, edits, { html_body, custom_format });
  });
  app.post('/api/projects/:id/signature/preview', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const { style, lines, format } = parse(z.object({ style: z.string().max(20), lines: z.string().max(50000).default(''),
      format: z.enum(['text', 'html']).default('text') }), req.body);
    return ai.previewSignature(id, user, style, lines, format);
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
      auto_followup_draft: z.boolean().optional(),
    }), req.body);
    return { guide: await ai.saveGuide(id, user.id, body) };
  });

  // Top of the Mail page: ready drafts across leads, to review and send one after another.
  app.get('/api/drafts/queue', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ projectId: z.uuid().optional(), mine: z.enum(['1', '0']).optional() }), req.query);
    const items = await ai.queue(user, { projectId: q.projectId, mine: q.mine === '1' });
    const drafting = q.projectId ? await ai.draftingCount(user, q.projectId) : 0;
    return { queue: items, total: items.length, drafting };
  });
  // "Check for missing first emails": writes a first email for new leads that should have one in the queue but don't.
  app.post('/api/drafts/queue/refresh', async (req) => {
    const user = requireUser(req);
    const b = parse(z.object({ projectId: z.uuid(), mine: z.boolean().optional() }), req.body);
    return ai.refreshFirstDrafts(user, { projectId: b.projectId, mine: b.mine });
  });

  app.get('/api/leads/:id/drafts', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    const sig = await ai.signatureFor(lead.project_id, user, lead);
    // photos a first email starts with when typed by hand (AI drafts pick them the same way)
    return { drafts: await ai.listForLead(id), signature: sig.text, signature_html: sig.html,
      first_photo_ids: await ai.firstEmailPhotos(lead), photo_sets: await ai.photoSets(lead) };
  });
  app.post('/api/leads/:id/drafts', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ kind: z.enum(['first', 'reply']).optional(), instructions: z.string().max(2000).optional(),
      current: z.object({ subject: z.string().max(300), body: z.string().max(50000), html: z.string().max(200000).optional() }).optional(),
      photoIds: z.array(z.uuid()).max(30).optional(), background: z.boolean().optional() }), req.body ?? {});
    return { draft: await ai.requestDraft(user, id, body) };
  });
  /** A template filled in for this lead, to insert into an email. */
  app.post('/api/leads/:id/fill-template', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { templateId } = parse(z.object({ templateId: z.uuid() }), req.body);
    return ai.fillTemplate(user, id, templateId);
  });
  /** How a draft is going: the web app asks this while the AI writes. */
  app.get('/api/drafts/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    return { draft: (await ai.getForUser(user, id)).draft };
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
    const body = parse(z.object({ subject: z.string().max(300).optional(), body: z.string().max(50000).optional(),
      html: z.string().max(200000).optional(), photoIds: z.array(z.uuid()).max(30).optional(),
      uploadIds: z.array(z.uuid()).max(30).optional() }), req.body ?? {});
    return { email: await ai.send(user, id, body) };
  });
  app.delete('/api/drafts/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await ai.discard(user, id);
    return { ok: true };
  });
}
