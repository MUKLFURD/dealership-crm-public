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
import { normalizeEmail } from '../../shared/phone.js';
import { looksLikeAdf, stripNul } from '../intake/parse.js';

export interface MailboxInput {
  from_name: string; email: string;
  smtp_host: string; smtp_port: number; smtp_secure: boolean; smtp_user: string; smtp_pass?: string;
  imap_host: string; imap_port: number; imap_secure: boolean; imap_user: string; imap_pass?: string;
  enabled: boolean;
}

interface MailboxRow {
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
  attachments: { filename: string; size: number; photoId?: string }[];
}

export interface Attachment { filename: string; content: Buffer; contentType: string; photoId?: string; uploadId?: string }
export interface EmailUpload {
  id: string; project_id: string; lead_id: string; file_name: string; stored_name: string; mime: string; size_bytes: number;
  created_by: string | null; created_at: Date;
}
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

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
   * Leads whose latest email is from the customer: they are waiting for an answer.
   * projectIds 'all' means every project.
   */
  async awaitingReply(projectIds: string[] | 'all'): Promise<{ lead_id: string; email_id: string; subject: string; created_at: Date }[]> {
    if (projectIds !== 'all' && !projectIds.length) return [];
    const sql = this.sql;
    return sql`select lead_id, id as email_id, subject, created_at from (
        select distinct on (lead_id) lead_id, id, subject, created_at, direction from emails
        where lead_id is not null ${projectIds === 'all' ? sql`` : sql`and project_id in ${sql(projectIds)}`}
        order by lead_id, created_at desc) last
      where direction = 'in'`;
  }

  /** Public view of the mailbox settings; passwords are never returned. */
  async mailbox(projectId: string) {
    const r = await this.row(projectId);
    if (!r) return null;
    const { smtp_pass_enc, imap_pass_enc, imap_uid_validity, imap_last_uid, ...pub } = r;
    return { ...pub, has_smtp_pass: !!smtp_pass_enc, has_imap_pass: !!imap_pass_enc };
  }

  private async row(projectId: string): Promise<MailboxRow | null> {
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

  private smtp(r: MailboxRow) {
    return { host: r.smtp_host, port: r.smtp_port, secure: r.smtp_secure, user: r.smtp_user, pass: this.box.decrypt(r.smtp_pass_enc) };
  }
  private imap(r: MailboxRow) {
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
  async sendToLead(lead: Lead, userId: string, msg: { subject: string; text: string; signature?: { text: string; html: string };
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
    // Only the first email to a lead is tracked.
    const isFirst = (await this.sql`select 1 from emails where lead_id = ${lead.id} and direction = 'out' limit 1`).length === 0;
    const openToken = isFirst && this.publicUrl ? randomBytes(18).toString('base64url') : null;
    const sig = msg.signature;
    const text = sig?.text.trim() ? `${msg.text.trim()}\n\n${sig.text.trim()}` : msg.text;
    const pixel = openToken
      ? `<img src="${this.publicUrl.replace(/\/$/, '')}/api/o/${openToken}.gif" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : '';
    const bodyHtml = msg.html?.trim() ? wrapHtml(cleanEmailHtml(msg.html)) : null;
    const html = bodyHtml || sig?.html || pixel ? (bodyHtml ?? textToHtml(msg.text.trim())) + (sig?.html ? `<br>${sig.html}` : sig?.text.trim() ? `<br>${textToHtml(sig.text.trim())}` : '') + pixel : undefined;
    let messageId: string;
    try {
      ({ messageId } = await this.transport.send(this.smtp(r), {
        // a copy to the project's own mailbox, so every email sent from the CRM is there too
        from, to: lead.email, bcc: r.email, subject: msg.subject, text, html, inReplyTo, references,
        attachments: files.map((f) => ({ filename: f.filename, content: f.content, contentType: f.contentType })),
      }));
    } catch (e) {
      // show the mail server's reason instead of a generic error, so the user can fix the mailbox settings
      throw new HttpError(502, `The email could not be sent: ${(e as Error).message || 'mail server error'}`);
    }
    const [email] = await this.sql<Email[]>`insert into emails (project_id, lead_id, direction, message_id, in_reply_to,
        refs, from_addr, to_addrs, subject, text_body, html_body, sent_by, open_token, attachments)
      values (${lead.project_id}, ${lead.id}, 'out', ${messageId}, ${inReplyTo ?? null}, ${references ?? ''},
        ${r.email}, ${lead.email}, ${msg.subject}, ${text}, ${bodyHtml}, ${userId}, ${openToken},
        ${this.sql.json(files.map((f) => ({ filename: f.filename, size: f.content.length, photoId: f.photoId, uploadId: f.uploadId })) as any)}) returning *`;
    await this.leads.addEvent(lead.id, 'email_out', { emailId: email.id, subject: msg.subject, attachments: files.length }, userId);
    if (isFirst) await this.sql`update leads set email_sent_at = coalesce(email_sent_at, now()) where id = ${lead.id}`;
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
