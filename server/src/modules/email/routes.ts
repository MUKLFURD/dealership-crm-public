import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Attachment, EmailService } from './service.js';
import type { CoreService } from '../core/service.js';
import type { LeadsService, Lead } from '../leads/service.js';
import type { User } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { htmlToText } from './html.js';

/** Body of an email from the editor: formatted HTML (the plain text is made from it), or plain text. */
export const emailBody = {
  text: z.string().max(50000).optional(), html: z.string().max(200000).optional(),
  photoIds: z.array(z.uuid()).max(30).optional(), uploadIds: z.array(z.uuid()).max(30).optional(),
};
export const plainText = (b: { text?: string; html?: string }) => (b.html?.trim() ? htmlToText(b.html) : (b.text ?? '').trim());

/** "https://smtp.titan.email/" -> "smtp.titan.email": people often paste the server as a link. */
export const cleanHost = (h: string) => h.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
const host = z.string().transform(cleanHost).pipe(z.string().min(1, 'Server is required')
  .regex(/^[a-z0-9.-]+$/i, 'Server should look like smtp.example.com (no spaces or https://)'));

const mailboxBody = z.object({
  from_name: z.string().max(100).default(''), email: z.string().max(200),
  smtp_host: host, smtp_port: z.number().int().min(1).max(65535), smtp_secure: z.boolean(),
  smtp_user: z.string().min(1), smtp_pass: z.string().optional(),
  imap_host: host, imap_port: z.number().int().min(1).max(65535), imap_secure: z.boolean(),
  imap_user: z.string().min(1), imap_pass: z.string().optional(),
  enabled: z.boolean().default(true),
});

export function emailRoutes(app: FastifyInstance, email: EmailService, core: CoreService, leads: LeadsService,
  photosAsAttachments: (projectId: string, ids: string[]) => Promise<Attachment[]>,
  signatureFor: (projectId: string, sender: User, lead: Lead) => Promise<{ text: string; html: string }>) {
  // Open tracking image. Public (email apps load it without logging in); always answers with the same 1x1 gif.
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  app.get('/api/o/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const token = file.replace(/\.gif$/, '');
    if (/^[A-Za-z0-9_-]{10,64}$/.test(token)) await email.recordOpen(token).catch((e) => req.log.error(e));
    return reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private').type('image/gif').send(GIF);
  });

  app.get('/api/projects/:id/mailbox', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { mailbox: await email.mailbox(id) };
  });

  app.put('/api/projects/:id/mailbox', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const mailbox = await email.saveMailbox(id, parse(mailboxBody, req.body));
    await core.audit(user.id, 'mailbox.save', id);
    return { mailbox };
  });

  app.post('/api/projects/:id/mailbox/test', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return email.testMailbox(id);
  });

  app.post('/api/projects/:id/mailbox/check', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { received: await email.poll(id) };
  });

  app.get('/api/leads/:id/emails', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.getForUser(user, id);
    return { emails: await email.forLead(id) };
  });

  /** Send without a draft (user typed it themselves). */
  app.post('/api/leads/:id/emails', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    const body = parse(z.object({ subject: z.string().min(1).max(300), replyToEmailId: z.uuid().nullable().optional(), ...emailBody }), req.body);
    const text = plainText(body);
    if (!text) throw badRequest('Write a message before sending');
    const attachments = [...await photosAsAttachments(lead.project_id, body.photoIds ?? []), ...await email.uploadAttachments(lead.id, body.uploadIds ?? [])];
    const signature = await signatureFor(lead.project_id, user, lead);
    return { email: await email.sendToLead(lead, user.id, { subject: body.subject, text, html: body.html, replyToEmailId: body.replyToEmailId, signature, attachments }) };
  });

  /** Pictures from the user's computer, for one email to this lead (multipart). Cars and their photos are not changed. */
  app.post('/api/leads/:id/uploads', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    const added = [];
    for await (const part of req.files({ limits: { fileSize: 25 * 1024 * 1024, files: 20 } })) {
      added.push(await email.addUpload(lead, user.id, part.filename, await part.toBuffer()));
    }
    if (!added.length) throw badRequest('No pictures were uploaded');
    return { uploads: added.map(({ stored_name, ...u }) => u) };
  });
  app.get('/api/uploads/:id', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const u = await email.getUpload(id);
    if (!u) throw notFound('Picture not found');
    await leads.getForUser(user, u.lead_id);
    reply.header('content-type', u.mime).header('cache-control', 'private, max-age=86400');
    return reply.send(await email.readUpload(u));
  });
}
