import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { cleanEmailHtml } from './html.js';
import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { SecretBox } from '../../shared/crypto.js';
import type { LeadsService, Lead } from '../leads/service.js';
import type { MailTransport, IncomingMail } from './transport.js';
import { badRequest, notFound, HttpError } from '../../shared/errors.js';
import { periodSince, type MetricsBy, type Period } from '../../shared/period.js';
import { normalizeEmail } from '../../shared/phone.js';
import { looksLikeAdf, stripNul } from '../intake/parse.js';

export interface MailboxInput {
  from_name: string; email: string;
  smtp_host: string; smtp_port: number; smtp_secure: boolean; smtp_user: string; smtp_pass?: string;
  imap_host: string; imap_port: number; imap_secure: boolean; imap_user: string; imap_pass?: string;
  enabled: boolean;
}

export interface MailboxRow {
  project_id: string; from_name: string; email: string;
  smtp_host: string; smtp_port: number; smtp_secure: boolean; smtp_user: string; smtp_pass_enc: string;
  imap_host: string; imap_port: number; imap_secure: boolean; imap_user: string; imap_pass_enc: string;
  enabled: boolean; imap_uid_validity: string | null; imap_last_uid: string;
  last_checked_at: Date | null; last_error: string | null;
}

export interface Email {
  id: string; project_id: string; lead_id: string | null; direction: 'in' | 'out';
  message_id: string | null; in_reply_to: string | null; refs: string;
  from_addr: string; to_addrs: string; subject: string; text_body: string; html_body: string | null;
  sent_by: string | null; created_at: Date;
  /** Set when the email carries the open-tracking image. */
  open_token: string | null; opened_at: Date | null;
  attachments: { filename: string; size: number; photoId?: string }[];
}

export interface Attachment { filename: string; content: Buffer; contentType: string; photoId?: string; uploadId?: string }
export interface EmailUpload {
  id: string; project_id: string; lead_id: string; file_name: string; stored_name: string; mime: string; size_bytes: number;
  created_by: string | null; created_at: Date;
}
export interface ScheduledEmail {
  id: string; project_id: string; lead_id: string; user_id: string | null; draft_id: string | null;
  subject: string; text_body: string; html_body: string | null; reply_to_email_id: string | null;
  photo_ids: string[]; upload_ids: string[]; send_at: Date;
  status: 'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled'; error: string | null; email_id: string | null; created_at: Date;
}
/** How a lead's email conversation is marked, like in a mail client. */
export interface ConversationFlags { starred?: boolean; pinned?: boolean; unread?: boolean; archived?: boolean }

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface EmailMetrics {
  /** by project; null: all projects together */ project_id?: string | null; /** by user; null: nobody */ user_id?: string | null;
  /** to and from leads */ sent: number; received: number;
  /** with people who are not leads */ other_sent: number; other_received: number;
  /** sent with open tracking, and opened */ tracked: number; opened: number;
  leads_emailed: number; leads_replied: number; /** median, from the lead coming in to our first email */ seconds_to_first: number | null;
}

/** Email: one mailbox per project, sending through SMTP and reading replies through IMAP. */
export class EmailService {
  constructor(
    private sql: Sql, private events: EventBus, private box: SecretBox,
    private leads: LeadsService, private transport: MailTransport,
    /** Public address of the CRM, for the open-tracking image. Empty turns tracking off. */
    private publicUrl = '',
    /** Where pictures uploaded for one email are kept (UPLOAD_DIR/mail/<project>/). */
    private uploadDir = 'uploads',
    private log: (msg: string, err?: unknown) => void = (m, e) => console.error(m, e ?? ''),
  ) {}

  /**
   * Turns a lead-provider email (ADF) into a lead and returns its id. Set by the app to the intake module,
   * so these leads are also in the project's inquiry log.
   */
  leadFromProviderEmail: ((projectId: string, adf: string) => Promise<string | null>) | null = null;

  /**
   * What a scheduled email needs when it goes out: the sender's signature and its attachments.
   * Set by the app (the signature lives in the AI module, car photos in inventory).
   */
  prepareScheduled: ((s: ScheduledEmail, lead: Lead) => Promise<{ signature: { text: string; html: string }; attachments: Attachment[] }>) | null = null;

  // ---- the conversation: star, pin, archive, read/unread, delete ----
  async setConversation(leadId: string, f: ConversationFlags) {
    const sql = this.sql;
    await sql`update leads set
      email_starred = ${f.starred ?? sql`email_starred`}, email_pinned = ${f.pinned ?? sql`email_pinned`},
      email_unread = ${f.unread ?? sql`email_unread`},
      email_archived_at = ${f.archived === undefined ? sql`email_archived_at` : f.archived ? sql`coalesce(email_archived_at, now())` : null}
      where id = ${leadId}`;
  }

  /** Removes the lead's emails from the CRM (not from the mailbox). The lead and its timeline stay. */
  async deleteConversation(leadId: string): Promise<number> {
    // also out of the copy of the mailbox on the Mail page, or they would show there again
    await this.sql`update mailbox_messages m set hidden_at = now() from leads l
      where l.id = ${leadId} and m.project_id = l.project_id and m.hidden_at is null
        and (m.addr = l.email or m.message_id in (select message_id from emails where lead_id = l.id))`;
    const rows = await this.sql`delete from emails where lead_id = ${leadId} returning id`;
    await this.sql`update leads set email_unread = false, email_archived_at = null where id = ${leadId}`;
    return rows.length;
  }

  async deleteEmail(id: string) {
    await this.sql`update mailbox_messages m set hidden_at = now() from emails e
      where e.id = ${id} and m.project_id = e.project_id and m.message_id = e.message_id`;
    await this.sql`delete from emails where id = ${id}`;
  }

  // ---- scheduled emails ----
  /** Scheduled, being sent, or failed (failed ones stay until someone sends or cancels them). */
  async scheduledFor(leadId: string): Promise<ScheduledEmail[]> {
    return this.sql<ScheduledEmail[]>`select * from scheduled_emails
      where lead_id = ${leadId} and status in ('scheduled', 'sending', 'failed') order by send_at, created_at`;
  }

  async getScheduled(id: string): Promise<ScheduledEmail | null> {
    const [s] = await this.sql<ScheduledEmail[]>`select * from scheduled_emails where id = ${id}`;
    return s ?? null;
  }

  async schedule(lead: Lead, userId: string, m: { subject: string; text: string; html?: string | null; replyToEmailId?: string | null;
    photoIds?: string[]; uploadIds?: string[]; draftId?: string | null; sendAt: Date }): Promise<ScheduledEmail> {
    if (!lead.email) throw badRequest('This lead has no email address');
    if (!(await this.isReady(lead.project_id))) throw badRequest('This project has no mailbox set up');
    if (m.sendAt.getTime() < Date.now() - 60_000) throw badRequest('Pick a time in the future');
    const [s] = await this.sql<ScheduledEmail[]>`insert into scheduled_emails (project_id, lead_id, user_id, draft_id, subject,
        text_body, html_body, reply_to_email_id, photo_ids, upload_ids, send_at)
      values (${lead.project_id}, ${lead.id}, ${userId}, ${m.draftId ?? null}, ${m.subject}, ${m.text}, ${m.html?.trim() ? m.html : null},
        ${m.replyToEmailId ?? null}, ${this.sql.json(m.photoIds ?? [])}, ${this.sql.json(m.uploadIds ?? [])}, ${m.sendAt}) returning *`;
    // the AI draft it came from is used up; it is marked sent when the email goes out
    if (m.draftId) await this.sql`update ai_drafts set status = 'discarded', updated_at = now() where id = ${m.draftId} and lead_id = ${lead.id} and status = 'ready'`;
    await this.leads.addEvent(lead.id, 'email_scheduled', { scheduledId: s.id, subject: m.subject, sendAt: m.sendAt.toISOString() }, userId);
    return s;
  }

  /** Stops a scheduled (or failed) email. Returns it, so the user can edit and send it again. */
  async cancelScheduled(id: string, userId: string): Promise<ScheduledEmail> {
    const [s] = await this.sql<ScheduledEmail[]>`update scheduled_emails set status = 'cancelled'
      where id = ${id} and status in ('scheduled', 'failed') returning *`;
    if (!s) throw badRequest('This email is already being sent');
    await this.leads.addEvent(s.lead_id, 'email_unscheduled', { scheduledId: s.id, subject: s.subject }, userId);
    return s;
  }

  /**
   * Run once when the server starts: an email still marked as being sent was cut off by a restart. It may or may not
   * have gone out, so it is not sent again by itself; it shows as not sent, for someone to check and send or cancel.
   */
  async recoverInterrupted(): Promise<number> {
    const rows = await this.sql`update scheduled_emails set status = 'failed',
      error = 'The CRM restarted while this was being sent. Check the mailbox to see if it went out before sending it again.'
      where status = 'sending' returning id`;
    return rows.length;
  }

  /** Sends scheduled emails whose time has come. Each is claimed first, so two servers cannot send one twice. */
  async sendDue(now = new Date()): Promise<number> {
    const due = await this.sql<ScheduledEmail[]>`update scheduled_emails set status = 'sending'
      where id in (select id from scheduled_emails where status = 'scheduled' and send_at <= ${now} order by send_at limit 20)
      returning *`;
    let n = 0;
    for (const s of due) {
      try {
        const lead = await this.leads.get(s.lead_id);
        if (!lead) throw new Error('The lead was deleted');
        const extra = this.prepareScheduled ? await this.prepareScheduled(s, lead) : { signature: undefined, attachments: [] };
        const email = await this.sendToLead(lead, s.user_id, {
          subject: s.subject, text: s.text_body, html: s.html_body, replyToEmailId: s.reply_to_email_id, ...extra,
        });
        await this.sql`update scheduled_emails set status = 'sent', email_id = ${email.id}, error = null where id = ${s.id}`;
        if (s.draft_id) await this.sql`update ai_drafts set status = 'sent', sent_email_id = ${email.id}, updated_at = now() where id = ${s.draft_id}`;
        n++;
      } catch (e) {
        this.log(`Scheduled email ${s.id} could not be sent`, e);
        await this.sql`update scheduled_emails set status = 'failed', error = ${(e as Error).message || 'Could not send'} where id = ${s.id}`;
      }
    }
    return n;
  }

  // ---- pictures uploaded for one email ----
  private mailDir(projectId: string) { return join(this.uploadDir, 'mail', projectId); }

  /** A picture from the user's computer, for one email to this lead. Shrunk like car photos; cars are not touched. */
  async addUpload(lead: Lead, userId: string, fileName: string, data: Buffer): Promise<EmailUpload> {
    let full: { data: Buffer; info: { width: number; height: number } };
    try {
      full = await sharp(data, { failOn: 'error' }).rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    } catch {
      throw badRequest(`${fileName} is not a picture we can read (use JPG, PNG, WebP or HEIC)`);
    }
    const stored = randomUUID();
    await mkdir(this.mailDir(lead.project_id), { recursive: true });
    await writeFile(join(this.mailDir(lead.project_id), `${stored}.jpg`), full.data);
    const base = fileName.replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'picture';
    const [u] = await this.sql<EmailUpload[]>`insert into email_uploads (project_id, lead_id, file_name, stored_name, mime, size_bytes, created_by)
      values (${lead.project_id}, ${lead.id}, ${base + '.jpg'}, ${stored}, 'image/jpeg', ${full.data.length}, ${userId}) returning *`;
    return u;
  }

  async getUpload(id: string): Promise<EmailUpload | null> {
    const [u] = await this.sql<EmailUpload[]>`select * from email_uploads where id = ${id}`;
    return u ?? null;
  }

  async readUpload(u: EmailUpload): Promise<Buffer> {
    try { return await readFile(join(this.mailDir(u.project_id), `${u.stored_name}.jpg`)); }
    catch { throw notFound(`The picture ${u.file_name} is missing. Upload it again.`); }
  }

  /** The uploaded pictures as attachments, only those uploaded for this lead. */
  async uploadAttachments(leadId: string, ids: string[]): Promise<Attachment[]> {
    if (!ids.length) return [];
    const rows = await this.sql<EmailUpload[]>`select * from email_uploads where id in ${this.sql(ids)} and lead_id = ${leadId}`;
    const byId = new Map(rows.map((u) => [u.id, u]));
    const out: Attachment[] = [];
    for (const id of ids) {
      const u = byId.get(id);
      if (u) out.push({ filename: u.file_name, content: await this.readUpload(u), contentType: u.mime, uploadId: u.id });
    }
    return out;
  }

  /**
   * Leads in these projects whose latest email is from the customer: they are waiting for an answer.
   */
  async awaitingReply(projectIds: string[]): Promise<{ lead_id: string; email_id: string; subject: string; created_at: Date }[]> {
    if (!projectIds.length) return [];
    const sql = this.sql;
    return sql`select lead_id, id as email_id, subject, created_at from (
        select distinct on (lead_id) lead_id, id, subject, created_at, direction from emails
        where lead_id is not null and project_id in ${sql(projectIds)}
        order by lead_id, created_at desc) last
      where direction = 'in'
        and not exists (select 1 from leads l where l.id = last.lead_id and l.email_archived_at is not null)
        and not exists (select 1 from scheduled_emails s where s.lead_id = last.lead_id and s.status in ('scheduled', 'sending')
          and s.created_at > last.created_at)`; // a follow-up planned before they wrote does not answer them
  }

  /** When we last wrote to each of these leads: sent an email, or scheduled one that is still to go out. */
  async lastWrote(leadIds: string[]): Promise<Map<string, Date>> {
    if (!leadIds.length) return new Map();
    const rows = await this.sql<{ lead_id: string; at: Date }[]>`select lead_id, max(created_at) as at from (
        select lead_id, created_at from emails where direction = 'out' and lead_id in ${this.sql(leadIds)}
        union all select lead_id, created_at from scheduled_emails where status in ('scheduled', 'sending') and lead_id in ${this.sql(leadIds)}
      ) x group by lead_id`;
    return new Map(rows.map((r) => [r.lead_id, r.at]));
  }

  /** Projects whose mailbox is on. */
  async readyProjects(): Promise<string[]> {
    return (await this.sql<{ project_id: string }[]>`select project_id from project_mailboxes where enabled`).map((r) => r.project_id);
  }

  /**
   * For follow-up emails: the leads whose latest email is ours, with nothing scheduled (or stuck) to go out. last_id is that email;
   * out and in_at also count the mailbox copy, so an email sent from another mail app moves the next follow-up back.
   */
  async unanswered(leadIds: string[]): Promise<Map<string, { last_id: string; out: Date[]; in_at: Date | null }>> {
    if (!leadIds.length) return new Map();
    const rows = await this.sql<{ lead_id: string; last_id: string; out: Date[]; in_at: Date | null }[]>`
      with last as (
        select distinct on (lead_id) lead_id, id, direction from emails where lead_id = any(${leadIds}::uuid[]) order by lead_id, created_at desc, id desc
      ), mail as (
        select lead_id, direction, created_at from emails where lead_id = any(${leadIds}::uuid[])
        union all
        select l.id, m.direction, m.created_at from leads l join mailbox_messages m on m.project_id = l.project_id and m.addr = l.email
        where l.id = any(${leadIds}::uuid[]) and not exists (select 1 from emails e where e.project_id = m.project_id and e.message_id = m.message_id)
      )
      select last.lead_id, last.id as last_id, array_agg(mail.created_at) filter (where mail.direction = 'out') as out,
        max(mail.created_at) filter (where mail.direction = 'in') as in_at
      from last join mail on mail.lead_id = last.lead_id
      where last.direction = 'out' and not exists (select 1 from scheduled_emails s where s.lead_id = last.lead_id and s.status in ('scheduled', 'sending', 'failed'))
      group by last.lead_id, last.id`;
    return new Map(rows.map((r) => [r.lead_id, r]));
  }

  /**
   * Emails sent and received in the period, per project (the row with project_id null is all of them together) or per user.
   * Counts what the Mail page shows: the emails on leads and the rest of the mailbox, each once. Spam leads are left out.
   * By user, an email counts for who sent it, and an answer for who last wrote to that lead before it, or else the lead's salesperson.
   * Emails sent from another mail app have no user.
   */
  async metrics(projectIds: string[], period: Period | number, by: MetricsBy = 'project'): Promise<EmailMetrics[]> {
    const since = await periodSince(this.sql, period);
    const sql = this.sql;
    const user = by === 'user';
    const groups = user ? sql`key` : sql`grouping sets ((key), ())`;
    return sql<EmailMetrics[]>`
      with msgs as (
        select e.project_id, e.lead_id, e.direction, e.sent_by, e.created_at, e.open_token is not null as tracked, e.opened_at is not null as opened
        from emails e where e.lead_id is not null and e.project_id = any(${projectIds}::uuid[])
        union all
        select m.project_id, l.id, m.direction, m.sent_by, m.created_at, false, false
        from mailbox_messages m
        left join lateral (select id from leads where project_id = m.project_id and email = m.addr order by created_at desc limit 1) l on true
        where m.project_id = any(${projectIds}::uuid[]) and m.hidden_at is null
          and not exists (select 1 from emails e where e.project_id = m.project_id and e.message_id = m.message_id and e.lead_id is not null)
      ), ok as (
        select msgs.*, ${user ? sql`case when msgs.direction = 'out' then msgs.sent_by else coalesce(
            (select e.sent_by from emails e where e.lead_id = msgs.lead_id and e.direction = 'out' and e.sent_by is not null and e.created_at <= msgs.created_at
              order by e.created_at desc limit 1), l.assigned_to) end` : sql`msgs.project_id`} as key
        from msgs left join leads l on l.id = msgs.lead_id where l.is_spam is not true
      ), counts as (
        select key,
          count(*) filter (where direction = 'out' and lead_id is not null)::int as sent,
          count(*) filter (where direction = 'in' and lead_id is not null)::int as received,
          count(*) filter (where direction = 'out' and lead_id is null)::int as other_sent,
          count(*) filter (where direction = 'in' and lead_id is null)::int as other_received,
          count(*) filter (where tracked)::int as tracked, count(*) filter (where opened)::int as opened
        from ok where created_at >= ${since} group by ${groups}
      ), last_in as (
        select lead_id, max(created_at) as at from ok where direction = 'in' and lead_id is not null group by lead_id
      ), written as (
        -- each lead we emailed in the period (by user: each user who emailed them), and whether they wrote after that
        select o.key, coalesce(i.at > o.at, false) as replied
        from (select key, lead_id, min(created_at) as at from ok where direction = 'out' and lead_id is not null and created_at >= ${since} group by 1, 2) o
        left join last_in i on i.lead_id = o.lead_id
      ), replies as (
        select key, count(*)::int as leads_emailed, count(*) filter (where replied)::int as leads_replied from written group by ${groups}
      ), firsts as (
        select distinct on (l.id) o.key, extract(epoch from o.created_at - l.created_at)::float8 as wait
        from leads l join ok o on o.lead_id = l.id and o.direction = 'out' and o.created_at >= l.created_at
        where l.created_at >= ${since} order by l.id, o.created_at
      ), speed as (
        select key, percentile_cont(0.5) within group (order by wait) as seconds_to_first from firsts group by ${groups}
      )
      select c.key as ${sql(`${by}_id`)}, c.sent, c.received, c.other_sent, c.other_received, c.tracked, c.opened,
        coalesce(r.leads_emailed, 0) as leads_emailed, coalesce(r.leads_replied, 0) as leads_replied, s.seconds_to_first
      from counts c left join replies r on r.key is not distinct from c.key
      left join speed s on s.key is not distinct from c.key`;
  }

  /** Public view of the mailbox settings; passwords are never returned. */
  async mailbox(projectId: string) {
    const r = await this.row(projectId);
    if (!r) return null;
    const { smtp_pass_enc, imap_pass_enc, imap_uid_validity, imap_last_uid, ...pub } = r;
    return { ...pub, has_smtp_pass: !!smtp_pass_enc, has_imap_pass: !!imap_pass_enc };
  }

  /** The mailbox with its (encrypted) passwords. Only for this module; never send it to the browser. */
  async row(projectId: string): Promise<MailboxRow | null> {
    const [r] = await this.sql<MailboxRow[]>`select * from project_mailboxes where project_id = ${projectId}`;
    return r ?? null;
  }

  async isReady(projectId: string): Promise<boolean> {
    const r = await this.row(projectId);
    return !!r?.enabled;
  }

  async saveMailbox(projectId: string, m: MailboxInput) {
    const email = normalizeEmail(m.email);
    if (!email) throw badRequest('Invalid mailbox email');
    const existing = await this.row(projectId);
    const smtpEnc = m.smtp_pass ? this.box.encrypt(m.smtp_pass) : existing?.smtp_pass_enc;
    const imapEnc = m.imap_pass ? this.box.encrypt(m.imap_pass) : existing?.imap_pass_enc;
    if (!smtpEnc || !imapEnc) throw badRequest('SMTP and IMAP passwords are required');
    const imapChanged = !existing || existing.imap_host !== m.imap_host || existing.imap_user !== m.imap_user;
    await this.sql`insert into project_mailboxes (project_id, from_name, email, smtp_host, smtp_port, smtp_secure,
        smtp_user, smtp_pass_enc, imap_host, imap_port, imap_secure, imap_user, imap_pass_enc, enabled)
      values (${projectId}, ${m.from_name}, ${email}, ${m.smtp_host}, ${m.smtp_port}, ${m.smtp_secure}, ${m.smtp_user},
        ${smtpEnc}, ${m.imap_host}, ${m.imap_port}, ${m.imap_secure}, ${m.imap_user}, ${imapEnc}, ${m.enabled})
      on conflict (project_id) do update set from_name = excluded.from_name, email = excluded.email,
        smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, smtp_secure = excluded.smtp_secure,
        smtp_user = excluded.smtp_user, smtp_pass_enc = excluded.smtp_pass_enc, imap_host = excluded.imap_host,
        imap_port = excluded.imap_port, imap_secure = excluded.imap_secure, imap_user = excluded.imap_user,
        imap_pass_enc = excluded.imap_pass_enc, enabled = excluded.enabled, last_error = null, updated_at = now()`;
    if (imapChanged) {
      await this.sql`update project_mailboxes set imap_uid_validity = null, imap_last_uid = 0 where project_id = ${projectId}`;
    }
    return this.mailbox(projectId);
  }

  smtp(r: MailboxRow) {
    return { host: r.smtp_host, port: r.smtp_port, secure: r.smtp_secure, user: r.smtp_user, pass: this.box.decrypt(r.smtp_pass_enc) };
  }
  imap(r: MailboxRow) {
    return { host: r.imap_host, port: r.imap_port, secure: r.imap_secure, user: r.imap_user, pass: this.box.decrypt(r.imap_pass_enc) };
  }

  /** Tries to log in to both servers. Returns a message per server. */
  async testMailbox(projectId: string) {
    const r = await this.row(projectId);
    if (!r) throw badRequest('Save the mailbox first');
    const result = { smtp: 'ok', imap: 'ok' };
    try { await this.transport.verify(this.smtp(r)); } catch (e) { result.smtp = (e as Error).message; }
    try { await this.transport.verifyImap(this.imap(r)); } catch (e) { result.imap = (e as Error).message; }
    return result;
  }

  async forLead(leadId: string): Promise<Email[]> {
    return this.sql<Email[]>`select * from emails where lead_id = ${leadId} order by created_at, id`;
  }

  async get(id: string): Promise<Email | null> {
    const [e] = await this.sql<Email[]>`select * from emails where id = ${id}`;
    return e ?? null;
  }

  /** Sends an email to a lead from the project's mailbox and records it on the timeline. */
  /** msg.text is the body; the signature (text and HTML) is added here. */
  async sendToLead(lead: Lead, userId: string | null, msg: { subject: string; text: string; signature?: { text: string; html: string };
    /** The body as formatted HTML from the editor (cleaned here); text stays the plain version. */
    html?: string | null;
    replyToEmailId?: string | null; attachments?: Attachment[] }) {
    if (!lead.email) throw badRequest('This lead has no email address');
    const r = await this.row(lead.project_id);
    if (!r || !r.enabled) throw badRequest('This project has no mailbox set up');
    const files = msg.attachments ?? [];
    const total = files.reduce((n, f) => n + f.content.length, 0);
    if (total > MAX_ATTACHMENT_BYTES) throw badRequest(`Attachments are ${(total / 1048576).toFixed(1)} MB; the limit is 10 MB. Remove some pictures.`);
    let inReplyTo: string | undefined;
    let references: string | undefined;
    if (msg.replyToEmailId) {
      const parent = await this.get(msg.replyToEmailId);
      if (parent?.message_id && parent.lead_id === lead.id) {
        inReplyTo = parent.message_id;
        references = [parent.refs, parent.message_id].filter(Boolean).join(' ');
      }
    }
    const from = r.from_name ? `"${r.from_name.replace(/"/g, '')}" <${r.email}>` : r.email;
    const isFirst = (await this.sql`select 1 from emails where lead_id = ${lead.id} and direction = 'out' limit 1`).length === 0;
    // every email is tracked, each with its own image
    const openToken = this.publicUrl ? randomBytes(18).toString('base64url') : null;
    const sig = msg.signature;
    const text = sig?.text.trim() ? `${msg.text.trim()}\n\n${sig.text.trim()}` : msg.text;
    const pixel = openToken
      ? `<img src="${this.publicUrl.replace(/\/$/, '')}/api/o/${openToken}.gif" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : '';
    const bodyHtml = msg.html?.trim() ? wrapHtml(cleanEmailHtml(msg.html)) : null;
    const html = bodyHtml || sig?.html || pixel ? (bodyHtml ?? textToHtml(msg.text.trim())) + (sig?.html ? `<br>${sig.html}` : sig?.text.trim() ? `<br>${textToHtml(sig.text.trim())}` : '') : undefined;
    const mail = { from, to: lead.email, subject: msg.subject, text, html, inReplyTo, references,
      attachments: files.map((f) => ({ filename: f.filename, content: f.content, contentType: f.contentType })) };
    let messageId: string;
    try {
      // a copy goes to the project's own mailbox, so every email sent from the CRM is there too. A tracked email's
      // copy is sent separately, without the tracking image: opening it there must not count as the customer opening it.
      ({ messageId } = await this.transport.send(this.smtp(r), pixel ? { ...mail, html: (html ?? '') + pixel } : { ...mail, bcc: r.email }));
    } catch (e) {
      // show the mail server's reason instead of a generic error, so the user can fix the mailbox settings
      throw new HttpError(502, `The email could not be sent: ${(e as Error).message || 'mail server error'}`);
    }
    if (pixel) {
      // the customer already has the email, so a failed copy is only logged, and nobody waits for it
      void this.transport.sendCopy(this.smtp(r), mail, r.email, messageId)
        .catch((e) => this.log(`The mailbox copy of an email to lead ${lead.id} could not be sent`, e));
    }
    const [email] = await this.sql<Email[]>`insert into emails (project_id, lead_id, direction, message_id, in_reply_to,
        refs, from_addr, to_addrs, subject, text_body, html_body, sent_by, open_token, attachments)
      values (${lead.project_id}, ${lead.id}, 'out', ${messageId}, ${inReplyTo ?? null}, ${references ?? ''},
        ${r.email}, ${lead.email}, ${msg.subject}, ${text}, ${bodyHtml}, ${userId}, ${openToken},
        ${this.sql.json(files.map((f) => ({ filename: f.filename, size: f.content.length, photoId: f.photoId, uploadId: f.uploadId })) as any)}) returning *`;
    await this.leads.addEvent(lead.id, 'email_out', { emailId: email.id, subject: msg.subject, attachments: files.length }, userId);
    if (isFirst) await this.sql`update leads set email_sent_at = coalesce(email_sent_at, now()) where id = ${lead.id}`;
    // answering a returning lead clears its "new request" mark in the list
    await this.sql`update leads set returned_at = null where id = ${lead.id} and returned_at is not null`;
    if (lead.status === 'new') {
      await this.sql`update leads set status = 'working' where id = ${lead.id} and status = 'new'`;
      await this.leads.addEvent(lead.id, 'status', { from: 'new', to: 'working', note: 'First email sent.' }, userId);
    }
    await this.events.emit('email.sent', { emailId: email.id, leadId: lead.id, projectId: lead.project_id });
    return email;
  }

  /** The tracking image was loaded. Returns true the first time. */
  async recordOpen(token: string): Promise<boolean> {
    const [e] = await this.sql<{ id: string; lead_id: string; first: boolean }[]>`
      update emails set open_count = open_count + 1, opened_at = coalesce(opened_at, now())
      where open_token = ${token} returning id, lead_id, open_count = 1 as first`;
    if (!e) return false;
    if (e.first && e.lead_id) await this.leads.markOpened(e.lead_id, e.id);
    return e.first;
  }

  /** Stores one incoming message. Matches it to a lead by sender address, or by the thread it replies to. */
  async ingest(projectId: string, mIn: IncomingMail): Promise<Email | null> {
    const m = stripNul(mIn);
    if (m.messageId) {
      const dup = await this.sql`select 1 from emails where project_id = ${projectId} and message_id = ${m.messageId}`;
      if (dup.length) return null;
    }
    const sender = normalizeEmail(m.fromAddr.split(',')[0]);
    // our own copies (the Bcc of emails sent from the CRM) are not customer replies
    const own = (await this.row(projectId))?.email;
    if (sender && own && sender === normalizeEmail(own)) return null;
    let lead = sender ? await this.leads.findByEmail(projectId, sender) : null;
    if (!lead && m.inReplyTo) {
      const [parent] = await this.sql<{ lead_id: string }[]>`select lead_id from emails
        where project_id = ${projectId} and message_id = ${m.inReplyTo} and lead_id is not null`;
      if (parent) lead = await this.leads.get(parent.lead_id);
    }
    // A lead from a lead provider (AutoTrader, Cars.com... send ADF): make the lead, as the website form would.
    // The email itself is not the customer writing, so it stays off the lead's conversation (the inquiry shows instead).
    let fromProvider = false;
    if (!lead) {
      const adf = [m.text, (m.html ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')].find((t) => looksLikeAdf(t));
      if (adf && this.leadFromProviderEmail) fromProvider = !!(await this.leadFromProviderEmail(projectId, adf));
    }
    const [email] = await this.sql<Email[]>`insert into emails (project_id, lead_id, direction, message_id, in_reply_to,
        refs, from_addr, to_addrs, subject, text_body, html_body, created_at, reviewed_at)
      values (${projectId}, ${lead?.id ?? null}, 'in', ${m.messageId}, ${m.inReplyTo}, ${m.references},
        ${m.fromAddr}, ${m.toAddrs}, ${m.subject}, ${m.text}, ${m.html}, ${m.date}, ${fromProvider ? new Date() : null})
      on conflict do nothing returning *`;
    if (!email) return null;
    if (lead) {
      // a new email from the customer: unread, and back out of the archive
      await this.sql`update leads set email_unread = true, email_archived_at = null where id = ${lead.id}`;
      await this.leads.addEvent(lead.id, 'email_in', { emailId: email.id, subject: m.subject });
      await this.events.emit('email.received', { emailId: email.id, leadId: lead.id, projectId });
    }
    return email;
  }

  /**
   * Checks one project's inbox for new mail.
   * Mail is saved in order; if one message cannot be saved, the next check starts again from it, so none is skipped.
   */
  async poll(projectId: string): Promise<number> {
    const r = await this.row(projectId);
    if (!r || !r.enabled) return 0;
    let res: Awaited<ReturnType<MailTransport['fetchNew']>>;
    try {
      // if the server renumbered its mail, look again at everything since the last good check
      const since = r.last_checked_at ? new Date(r.last_checked_at.getTime() - 24 * 3600_000) : null;
      res = await this.transport.fetchNew(this.imap(r), r.imap_uid_validity, Number(r.imap_last_uid), since);
    } catch (e) {
      await this.sql`update project_mailboxes set last_checked_at = now(), last_error = ${(e as Error).message}
        where project_id = ${projectId}`;
      return 0;
    }
    let n = 0;
    let done = Number(r.imap_uid_validity === res.uidValidity ? r.imap_last_uid : 0);
    let error: string | null = null;
    for (const m of [...res.messages].sort((a, b) => a.uid - b.uid)) {
      try {
        if (await this.ingest(projectId, m)) n++;
      } catch (e) {
        this.log(`Could not save email uid ${m.uid} for project ${projectId}`, e);
        try {
          // keep at least who sent it and the subject, so it is never skipped without a trace
          await this.sql`insert into emails (project_id, direction, message_id, from_addr, to_addrs, subject, text_body, created_at)
            values (${projectId}, 'in', ${m.messageId}, ${stripNul(m.fromAddr)}, ${stripNul(m.toAddrs)}, ${stripNul(m.subject)},
              ${'(This email could not be read in full: ' + (e as Error).message + ')'}, ${m.date})
            on conflict do nothing`;
        } catch (e2) {
          error = `An email could not be saved and will be tried again: ${(e2 as Error).message}`;
          break;
        }
      }
      done = Math.max(done, m.uid);
    }
    const latest = error ? done : Math.max(done, res.latestUid);
    await this.sql`update project_mailboxes set imap_uid_validity = ${res.uidValidity}, imap_last_uid = ${latest},
      last_checked_at = ${error ? this.sql`last_checked_at` : this.sql`now()`}, last_error = ${error} where project_id = ${projectId}`;
    return n;
  }

  /**
   * Emails from people who are not leads: a new customer writing in, or a lead provider's email.
   * Kept for 90 days, newest first, until someone makes a lead or says it is not one.
   */
  async unmatched(projectId: string) {
    return this.sql<Pick<Email, 'id' | 'from_addr' | 'to_addrs' | 'subject' | 'text_body' | 'created_at'>[]>`
      select id, from_addr, to_addrs, subject, left(text_body, 4000) as text_body, created_at from emails
      where project_id = ${projectId} and direction = 'in' and lead_id is null and reviewed_at is null
        and created_at > now() - interval '90 days'
      order by created_at desc limit 500`;
  }

  async unmatchedCount(projectId: string): Promise<number> {
    const [{ n }] = await this.sql<{ n: number }[]>`select count(*)::int as n from emails
      where project_id = ${projectId} and direction = 'in' and lead_id is null and reviewed_at is null
        and created_at > now() - interval '90 days'`;
    return n;
  }

  /** Puts an email (and any other unmatched ones from the same sender) on a lead's timeline. */
  async attachToLead(e: Email, lead: Lead) {
    const sender = normalizeEmail(e.from_addr.split(',')[0]);
    const rows = await this.sql<Email[]>`update emails set lead_id = ${lead.id}
      where project_id = ${e.project_id} and direction = 'in' and lead_id is null
        and (id = ${e.id} ${sender ? this.sql`or lower(split_part(from_addr, ',', 1)) = ${sender}` : this.sql``})
      returning *`;
    for (const r of rows.sort((a, b) => +a.created_at - +b.created_at)) {
      await this.leads.addEvent(lead.id, 'email_in', { emailId: r.id, subject: r.subject });
    }
    return rows.length;
  }

  async markReviewed(id: string) {
    await this.sql`update emails set reviewed_at = now() where id = ${id} and lead_id is null`;
  }

  async pollAll(): Promise<void> {
    const rows = await this.sql<{ project_id: string }[]>`select project_id from project_mailboxes where enabled`;
    for (const r of rows) await this.poll(r.project_id);
  }
}

/** The editor's HTML in the same font block as plain emails. */
export function wrapHtml(html: string): string {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${html}</div>`;
}

/** Plain text to simple HTML: escaped, with line breaks kept. */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${esc.replace(/\r?\n/g, '<br>')}</div>`;
}
