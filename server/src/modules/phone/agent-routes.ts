import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idParam, parse, requireAdmin } from '../../shared/http.js';
import { badRequest } from '../../shared/errors.js';
import { workspaceOf, type CoreService } from '../core/service.js';
import { AGENT_MODES, LESSON_BYTES, VOICE_MODELS, VOICES, type Agent } from './agents.js';
import { LOCAL, LOCAL_VOICES } from './agent-local.js';
import { TRY_PATH } from './agent-try.js';
import type { PhoneService } from './service.js';

const project = z.object({ projectId: z.uuid() });

/** Admin: the AI agents that answer calls. Their name, projects and on/off are changed like any member's (core and leads routes). */
export function agentRoutes(app: FastifyInstance, phones: PhoneService, core: CoreService) {
  const { agents } = phones;
  const view = async ({ workspace_id: _, ...a }: Agent, projects?: string[]) => {
    const p = projects ?? await core.projectsOfUser(a.id);
    return { ...a, projects: p, problems: await agents.problems({ ...a, workspace_id: _, projects: p }), speeds: await agents.speeds(a.id) };
  };
  app.get('/api/phone/agents', async (req) => {
    const admin = requireAdmin(req), key = await agents.voiceKey(workspaceOf(admin)), local = await agents.localAi(workspaceOf(admin));
    return { agents: await Promise.all((await agents.list(admin)).map(({ projects, ...a }) => view(a, projects))), key: key ? (key.own ? 'own' : 'settings') : null, models: VOICE_MODELS, voices: VOICES, localVoices: LOCAL_VOICES, local: local && { address: local.address, hasKey: !!local.key } };
  });
  app.post('/api/phone/agents', async (req) => {
    const admin = requireAdmin(req);
    const a = await agents.create(admin, parse(z.object({ name: z.string().trim().min(1, 'Give the agent a name').max(60) }), req.body).name);
    await core.audit(admin.id, 'phone.agent_create', a.id);
    return { agent: await view(a) };
  });
  app.patch('/api/phone/agents/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    const a = await agents.save(admin, id, parse(z.object({
      instructions: z.string().max(20_000).optional(), opening: z.string().max(500).optional(), guide: z.string().max(30_000).optional(), mode: z.enum(AGENT_MODES).optional(),
      model: z.string().trim().regex(/^[\w.-]{1,80}$/, 'Type the model name the way OpenAI writes it').optional(), voice: z.enum([...VOICES, ...LOCAL_VOICES]).optional(), pace: z.enum(['fast', 'calm']).optional(), tell_prices: z.boolean().optional(), transfer: z.boolean().optional(),
    }), req.body));
    await core.audit(admin.id, 'phone.agent_update', id);
    return { agent: await view(a) };
  });
  app.put('/api/phone/agents-key', async (req) => {
    const admin = requireAdmin(req);
    // empty: back to the key in AI settings
    await agents.saveKey(workspaceOf(admin), parse(z.object({ apiKey: z.string().trim().max(300) }), req.body).apiKey);
    await core.audit(admin.id, 'phone.agent_key');
    return { ok: true };
  });

  app.put('/api/phone/agents-local', async (req) => {
    const admin = requireAdmin(req), b = parse(z.object({ address: z.string().trim().max(300), key: z.string().trim().max(300).optional() }), req.body);
    // empty: there is no such computer any more
    await agents.saveLocalAi(workspaceOf(admin), b.address, b.key);
    await core.audit(admin.id, 'phone.agent_local');
    return { ok: true };
  });
  app.get('/api/phone/agents-local/check', async (req) => agents.checkLocal(workspaceOf(requireAdmin(req))));

  app.get('/api/phone/agents-distance', async (req) => ({ ms: await agents.distance(workspaceOf(requireAdmin(req))) }));

  // ---- talking to it in the browser ----
  app.post('/api/phone/agents/:id/try', async (req) => {
    const admin = requireAdmin(req), b = parse(project.extend({ offer: z.string().max(100_000).optional() }), req.body);
    const { id } = parse(idParam, req.params);
    if ((await agents.managed(admin, id)).model === LOCAL) return { line: `${TRY_PATH}?word=${await phones.tries.expect(admin, id, b.projectId)}` };
    return agents.tryOut(admin, id, b.projectId, b.offer);
  });
  app.post('/api/phone/agents/:id/try/tool', async (req) => {
    const admin = requireAdmin(req);
    const b = parse(project.extend({ name: z.string().max(60), args: z.record(z.string(), z.unknown()) }), req.body);
    const a = await agents.managed(admin, parse(idParam, req.params).id);
    await core.assertProjectAccess(admin, b.projectId);
    return { output: await agents.runTool(a, b.projectId, null, b.name, b.args) };
  });

  // ---- learning from real calls ----
  app.get('/api/phone/agents/:id/lessons', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    return { lessons: await agents.lessons(admin, id), calls: await agents.callsToLearnFrom(admin, id) };
  });
  app.post('/api/phone/agents/:id/lessons', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    await agents.learnFromCalls(admin, id, parse(z.object({ callIds: z.array(z.uuid()).min(1).max(50) }), req.body).callIds, async (callId) => (await phones.recording(admin, callId)).data);
    return { lessons: await agents.lessons(admin, id) };
  });
  app.post('/api/phone/agents/:id/lessons/files', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    let n = 0;
    for await (const part of req.files({ limits: { fileSize: LESSON_BYTES, files: 10 } })) { await agents.learnFromFile(admin, id, part.filename, await part.toBuffer()); n++; }
    if (!n) throw badRequest('No recordings were uploaded');
    return { lessons: await agents.lessons(admin, id) };
  });
  app.delete('/api/phone/agents/:id/lessons/:lesson', async (req) => {
    const admin = requireAdmin(req), p = parse(z.object({ id: z.uuid(), lesson: z.uuid() }), req.params);
    await agents.forget(admin, p.id, p.lesson);
    return { lessons: await agents.lessons(admin, p.id) };
  });
  app.post('/api/phone/agents/:id/guide', async (req) => agents.writeGuide(requireAdmin(req), parse(idParam, req.params).id));
}
