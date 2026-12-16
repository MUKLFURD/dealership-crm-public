import type { FastifyInstance } from 'fastify';
import type { IntakeService } from './service.js';
import type { CoreService } from '../core/service.js';

export function intakeRoutes(app: FastifyInstance, intake: IntakeService, core: CoreService) {
  // Public webhook. The token in the URL identifies the project; keep it secret.
  app.post('/api/intake/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const project = await core.projectByIntakeToken(token);
    if (!project) return reply.code(404).send({ error: 'Unknown intake link' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const r = await intake.receive(project.id, body);
    if (!r.leadId) return reply.code(202).send({ ok: true, note: 'Saved, but no email or phone to make a lead' });
    return { ok: true, leadId: r.leadId, created: r.created };
  });
}
