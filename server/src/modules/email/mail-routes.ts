import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CoreService, User } from '../core/service.js';
import type { Lead, LeadsService } from '../leads/service.js';
import type { Attachment, EmailService } from './service.js';
import type { MailService } from './mail.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';
import { periodSchema } from '../../shared/period.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { htmlToText } from './html.js';

/** The Mail page: the project's whole mailbox. Everyone in the project can read and send, like with leads. */
export function mailRoutes(app: FastifyInstance, mail: MailService, email: EmailService, core: CoreService, leads: LeadsService,
  signatureFor: (projectId: string, sender: User, lead: Lead | null) => Promise<{ text: string; html: string }>) {
  const addrQuery = z.object({ addr: z.string().min(1).max(300) });
  const access = async (req: Parameters<typeof requireUser>[0]) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { user, id };
  };

  app.get('/api/admin/metrics/email', async (req) => {
    const admin = requireAdmin(req);
    const { days } = parse(z.object({ days: periodSchema.default('30') }), req.query);
    const ids = await core.projectIdsFor(admin);
    return { metrics: await email.metrics(ids, days), users: await email.metrics(ids, days, 'user') };
  });

  app.get('/api/projects/:id/mail', async (req) => {
    const { user, id } = await access(req);
    const q = parse(z.object({ view: z.enum(['inbox', 'sent', 'starred', 'archived']).default('inbox'), q: z.string().max(200).optional(),
      mine: z.enum(['1', '0']).optional(), limit: z.coerce.number().int().min(1).max(1000).default(50) }), req.query);
    return mail.threads(id, { view: q.view, q: q.q, mineFor: q.mine === '1' ? user.id : undefined, limit: q.limit });
  });

  /** Looks for new mail now, instead of within a minute. */
  app.post('/api/projects/:id/mail/check', async (req) => {
    const { id } = await access(req);
    await email.poll(id);
    const copy = mail.sync(id).then(() => true, (e) => { throw badRequest(`The mailbox could not be read: ${(e as Error).message}`); });
    // the first copy is long: answer after a while and let it go on
    let timer: NodeJS.Timeout | undefined;
    const done = await Promise.race([copy, new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 10_000); })]).finally(() => clearTimeout(timer));
    copy.catch(() => {});
    return { done };
  });

  app.get('/api/projects/:id/mail/thread', async (req) => {
    const { id } = await access(req);
    return mail.thread(id, parse(addrQuery, req.query).addr);
  });
  app.patch('/api/projects/:id/mail/thread', async (req) => {
    const { id } = await access(req);
    const b = parse(addrQuery.extend({ starred: z.boolean().optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), unread: z.boolean().optional() }), req.body);
    await mail.setThread(id, b.addr, b);
    return { ok: true };
  });
  app.delete('/api/projects/:id/mail/thread', async (req) => {
    const { user, id } = await access(req);
    const { addr } = parse(addrQuery, req.query);
    const deleted = await mail.deleteThread(id, addr);
    await core.audit(user.id, 'mail.delete_thread', id, { addr, emails: deleted });
    return { deleted };
  });

  /** For a lead's conversation: mailbox emails with them that are not on the lead, and the files they sent. */
  app.get('/api/leads/:id/mail', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    return { messages: lead.email ? await mail.messages(lead.project_id, lead.email) : [], files: await mail.leadFiles(id) };
  });

  app.get('/api/mail/:id/files/:index', async (req, reply) => {
    const user = requireUser(req);
    const { id, index } = parse(z.object({ id: z.uuid(), index: z.coerce.number().int().min(0).max(500) }), req.params);
    const projectId = await mail.projectOf(id);
    if (!projectId || !(await core.canAccessProject(user, projectId))) throw notFound('File not found');
    const f = await mail.file(id, index);
    // always a download: a file from a stranger must never open as a page of the CRM
    return reply.header('content-type', 'application/octet-stream').header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .send(f.content);
  });

  /** Writes to anyone (multipart: to, subject, html, replyToId and files). */
  app.post('/api/projects/:id/mail', async (req) => {
    const { user, id } = await access(req);
    const fields: Record<string, string> = {};
    const files: Attachment[] = [];
    for await (const part of req.parts({ limits: { fileSize: 10 * 1024 * 1024, files: 20, fieldSize: 500_000 } })) {
      if (part.type === 'file') files.push({ filename: part.filename || 'file', content: await part.toBuffer(), contentType: part.mimetype });
      else fields[part.fieldname] = String(part.value ?? '');
    }
    const b = parse(z.object({ to: z.string().max(2000), subject: z.string().trim().min(1, 'Add a subject').max(300),
      html: z.string().max(200000), replyToId: z.uuid().optional() }), fields);
    const text = htmlToText(b.html);
    if (!text) throw badRequest('Write a message before sending');
    return mail.send(id, user.id, { ...b, text, files, signatureFor: (lead) => signatureFor(id, user, lead) });
  });
}
