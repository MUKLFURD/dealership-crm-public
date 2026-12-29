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

  // ---- emails from people who are not leads ----
  app.get('/api/projects/:id/unmatched-emails', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { emails: await email.unmatched(id) };
  });

  const unmatchedFor = async (req: Parameters<typeof requireUser>[0]) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const e = await email.get(id);
    if (!e || e.direction !== 'in' || !(await core.canAccessProject(user, e.project_id))) throw notFound('Email not found');
    return { user, e };
  };

  /** Makes a lead from an email (or adds it to the existing lead with that address), and puts the email on its timeline. */
  app.post('/api/emails/:id/lead', async (req) => {
    const { user, e } = await unmatchedFor(req);
    const b = parse(z.object({
      first_name: z.string().max(100).default(''), last_name: z.string().max(100).default(''),
      email: z.string().max(200).nullish(), phone: z.string().max(50).nullish(),
      vehicle_interest: z.string().max(300).default(''), message: z.string().max(5000).default(''),
      postal_code: z.string().max(20).default(''),
    }), req.body);
    if (e.lead_id) return { leadId: e.lead_id, created: false };
    const { lead, created } = await leads.upsertFromInquiry(e.project_id, null, {
      firstName: b.first_name.trim(), lastName: b.last_name.trim(), email: b.email ?? e.from_addr.split(',')[0], phone: b.phone ?? null,
      vehicleInterest: b.vehicle_interest.trim(), message: b.message.trim(), postalCode: b.postal_code.trim(), source: 'Email',
    }, { channel: 'email', addedBy: user.id });
    await email.attachToLead(e, lead);
    await core.audit(user.id, 'email.make_lead', e.id, { leadId: lead.id });
    return { leadId: lead.id, created };
  });

  app.post('/api/emails/:id/not-a-lead', async (req) => {
    const { user, e } = await unmatchedFor(req);
    await email.markReviewed(e.id);
    await core.audit(user.id, 'email.not_a_lead', e.id);
    return { ok: true };
  });

  app.get('/api/leads/:id/emails', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.getForUser(user, id);
    // tracked: the email has the tracking image, so "not opened yet" can be told from "we cannot know". The token itself stays here.
    return { emails: (await email.forLead(id)).map(({ open_token, ...e }) => ({ ...e, tracked: !!open_token })) };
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

  // ---- the conversation, like a mail client ----
  app.patch('/api/leads/:id/conversation', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.getForUser(user, id);
    const f = parse(z.object({ starred: z.boolean().optional(), pinned: z.boolean().optional(),
      unread: z.boolean().optional(), archived: z.boolean().optional() }), req.body);
    await email.setConversation(id, f);
    return { lead: await leads.get(id) };
  });

  /** Deletes the lead's emails from the CRM (the mailbox keeps them). The lead stays. */
  app.delete('/api/leads/:id/emails', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.getForUser(user, id);
    const n = await email.deleteConversation(id);
    await core.audit(user.id, 'email.delete_conversation', id, { emails: n });
    return { deleted: n };
  });

  app.delete('/api/emails/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const e = await email.get(id);
    if (!e?.lead_id) throw notFound('Email not found');
    await leads.getForUser(user, e.lead_id);
    await email.deleteEmail(id);
    await core.audit(user.id, 'email.delete', id, { leadId: e.lead_id });
    return { ok: true };
  });

  // ---- scheduled emails ----
  app.get('/api/leads/:id/scheduled', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.getForUser(user, id);
    return { scheduled: await email.scheduledFor(id) };
  });

  /** Sends later, by itself. The signature is added when it goes out. */
  app.post('/api/leads/:id/scheduled', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    const body = parse(z.object({ subject: z.string().min(1).max(300), replyToEmailId: z.uuid().nullable().optional(),
      draftId: z.uuid().nullable().optional(), sendAt: z.iso.datetime({ offset: true }), ...emailBody }), req.body);
    const text = plainText(body);
    if (!text) throw badRequest('Write a message before scheduling it');
    const scheduled = await email.schedule(lead, user.id, { subject: body.subject, text, html: body.html, replyToEmailId: body.replyToEmailId,
      photoIds: body.photoIds, uploadIds: body.uploadIds, draftId: body.draftId, sendAt: new Date(body.sendAt) });
    await core.audit(user.id, 'email.schedule', scheduled.id, { leadId: lead.id, sendAt: body.sendAt });
    return { scheduled };
  });

  /** Cancels a scheduled email and returns it, so it can be edited and sent again. */
  app.delete('/api/scheduled/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const s = await email.getScheduled(id);
    if (!s) throw notFound('Scheduled email not found');
    await leads.getForUser(user, s.lead_id);
    const scheduled = await email.cancelScheduled(id, user.id);
    await core.audit(user.id, 'email.unschedule', id, { leadId: s.lead_id });
    return { scheduled };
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
