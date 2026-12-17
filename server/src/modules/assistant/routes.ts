import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AssistantService } from './service.js';
import type { CoreService } from '../core/service.js';
import { parse, requireAdmin, requireUser } from '../../shared/http.js';

export function assistantRoutes(app: FastifyInstance, assistant: AssistantService, core: CoreService) {
  // Each user only ever sees and changes their own chat.
  app.get('/api/assistant/messages', async (req) => {
    const user = requireUser(req);
    return { messages: await assistant.history(user.id) };
  });
  app.post('/api/assistant/messages', async (req) => {
    const user = requireUser(req);
    const { content } = parse(z.object({ content: z.string().min(1).max(20000) }), req.body);
    return assistant.send(user, content);
  });
  app.delete('/api/assistant/messages', async (req) => {
    const user = requireUser(req);
    await assistant.clear(user.id);
    return { ok: true };
  });

  app.get('/api/admin/assistant', async (req) => { requireAdmin(req); return { settings: await assistant.publicWebSettings() }; });
  app.put('/api/admin/assistant', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(z.object({ backend: z.enum(['duckduckgo', 'brave', 'tavily', 'off']), apiKey: z.string().max(1000).optional() }), req.body);
    const settings = await assistant.saveWebSettings(body);
    await core.audit(admin.id, 'assistant.web_settings', '', { backend: body.backend, keyChanged: !!body.apiKey });
    return { settings };
  });
  app.post('/api/admin/assistant/test', async (req) => {
    requireAdmin(req);
    const { query } = parse(z.object({ query: z.string().max(400).optional() }), req.body ?? {});
    return assistant.testSearch(query || undefined);
  });
}
