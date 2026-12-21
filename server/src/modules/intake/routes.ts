import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { IntakeService } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';
import { notFound } from '../../shared/errors.js';
import { periodSchema } from '../../shared/period.js';

const BODY_LIMIT = 2 * 1024 * 1024;

export function intakeRoutes(app: FastifyInstance, intake: IntakeService, core: CoreService) {
  // Public webhook. The token in the URL identifies the project; keep it secret.
  // Its own scope reads every body as text, whatever the Content-Type (JSON, form fields, ADF/XML, plain text, none),
  // so a sender with an odd format or broken JSON still gets its inquiry saved instead of an error.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'string', bodyLimit: BODY_LIMIT }, (_req, body, done) => done(null, body));
    scope.post('/api/intake/:token', async (req, reply) => {
      const { token } = req.params as { token: string };
      const project = await core.projectByIntakeToken(token);
      if (!project) {
        req.log.warn({ token: token.slice(0, 4) + '…' }, 'intake: unknown intake link, inquiry not saved');
        return reply.code(404).send({ error: 'Unknown intake link' });
      }
      const raw = typeof req.body === 'string' ? req.body : '';
      const contentType = String(req.headers['content-type'] ?? '');
      // a form that sends the details in the link (?email=...) instead of the body
      const query = req.query && typeof req.query === 'object' ? req.query as Record<string, unknown> : {};
      const body = raw.trim() ? raw : Object.keys(query).length ? query : raw;
      const r = await intake.receive(project.id, body, { rawBody: raw || null, contentType });
      if (r.failed) return reply.code(202).send({ ok: true, note: 'Saved. The lead will be made shortly.' });
      if (!r.leadId) return reply.code(202).send({ ok: true, note: 'Saved, but no email or phone to make a lead. It is listed under Not in leads.' });
      return { ok: true, leadId: r.leadId, created: r.created };
    });
  });

  // ---- inquiries that did not become a lead, and the log of every inquiry ----
  app.get('/api/projects/:id/inquiries', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    // days: the shared date filter (today, 1, 3, 7, 30, 90 or all); the log defaults to 30 days
    const q = parse(z.object({ view: z.enum(['review', 'all']).default('review'), days: periodSchema.optional() }), req.query);
    const period = q.days ?? (q.view === 'all' ? '30' : undefined);
    return { inquiries: await intake.list(id, { review: q.view === 'review', period }) };
  });

  const inquiryFor = async (req: Parameters<typeof requireUser>[0]) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const inq = await intake.get(id);
    if (!inq || !(await core.canAccessProject(user, inq.project_id))) throw notFound('Inquiry not found');
    return { user, inq };
  };

  app.post('/api/inquiries/:id/lead', async (req) => {
    const { user, inq } = await inquiryFor(req);
    const b = parse(z.object({
      first_name: z.string().max(100).default(''), last_name: z.string().max(100).default(''),
      email: z.string().max(200).nullish(), phone: z.string().max(50).nullish(),
      vehicle_interest: z.string().max(300).default(''), message: z.string().max(5000).default(''),
      postal_code: z.string().max(20).default(''), source: z.string().max(200).optional(),
    }), req.body);
    const r = await intake.makeLead(inq, user.id, {
      firstName: b.first_name.trim(), lastName: b.last_name.trim(), email: b.email ?? null, phone: b.phone ?? null,
      vehicleInterest: b.vehicle_interest.trim(), message: b.message.trim(), postalCode: b.postal_code.trim(),
      source: b.source ?? inq.source,
    });
    await core.audit(user.id, 'inquiry.make_lead', inq.id, { leadId: r.leadId });
    return { leadId: r.leadId, created: r.created };
  });

  app.post('/api/inquiries/:id/dismiss', async (req) => {
    const { user, inq } = await inquiryFor(req);
    await intake.dismiss(inq.id);
    await core.audit(user.id, 'inquiry.dismiss', inq.id);
    return { ok: true };
  });
}
