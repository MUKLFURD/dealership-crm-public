import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_IMAGE_BYTES, MAX_IMAGES, type AssistantService } from './service.js';
import { workspaceOf, type CoreService } from '../core/service.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';

export function assistantRoutes(app: FastifyInstance, assistant: AssistantService, core: CoreService) {
  // Each user only ever sees and changes their own chats.
  const chatBody = z.object({ title: z.string().max(200).optional(), instructions: z.string().max(10000).optional() });
  app.get('/api/assistant/chats', async (req) => {
    const user = requireUser(req);
    return { chats: await assistant.chats(user) };
  });
  app.post('/api/assistant/chats', async (req) => {
    const user = requireUser(req);
    return { chat: await assistant.createChat(user, parse(chatBody, req.body ?? {})) };
  });
  app.patch('/api/assistant/chats/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    return { chat: await assistant.updateChat(user, id, parse(chatBody, req.body ?? {})) };
  });
  app.delete('/api/assistant/chats/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await assistant.deleteChat(user, id);
    return { ok: true };
  });
  app.get('/api/assistant/chats/:id/messages', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await assistant.chat(user, id);
    return { messages: await assistant.history(user.id, id) };
  });
  // Pictures come as base64 in the JSON body, so this route takes bigger bodies than the rest.
  app.post('/api/assistant/chats/:id/messages', { bodyLimit: 30 * 1024 * 1024 }, async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { content, images, token } = parse(z.object({
      content: z.string().max(20000),
      images: z.array(z.string().max(Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 100)).max(MAX_IMAGES).optional(),
      /** Any id the page picks, so Stop can name this message. */
      token: z.string().max(100).optional(),
    }), req.body);
    const uploads = (images ?? []).map((b64) => ({ mime: '', data: Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64') }));
    return assistant.send(user, id, content, uploads, token);
  });
  // The Stop button: cancels the answer being worked on and takes the message back out of the chat.
  app.post('/api/assistant/chats/:id/stop', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { token } = parse(z.object({ token: z.string().max(100).optional() }), req.body ?? {});
    return assistant.stop(user, id, token);
  });
  app.get('/api/assistant/images/:id', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const img = await assistant.image(user.id, id);
    return reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff').send(Buffer.from(img.data));
  });

  app.get('/api/admin/assistant', async (req) => ({ settings: await assistant.publicWebSettings(workspaceOf(requireAdmin(req))) }));
  app.put('/api/admin/assistant', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(z.object({ backend: z.enum(['duckduckgo', 'brave', 'tavily', 'off']), apiKey: z.string().max(1000).optional() }), req.body);
    const settings = await assistant.saveWebSettings(workspaceOf(admin), body);
    await core.audit(admin.id, 'assistant.web_settings', '', { backend: body.backend, keyChanged: !!body.apiKey });
    return { settings };
  });
  app.post('/api/admin/assistant/test', async (req) => {
    const admin = requireAdmin(req);
    const { query } = parse(z.object({ query: z.string().max(400).optional() }), req.body ?? {});
    return assistant.testSearch(workspaceOf(admin), query || undefined);
  });
}
