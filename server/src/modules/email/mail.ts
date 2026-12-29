import type { Sql } from '../../db.js';
import type { LeadsService } from '../leads/service.js';
import type { FolderMail, MailFolder, MailTransport } from './transport.js';
import { type Attachment, type EmailService, MAX_ATTACHMENT_BYTES, textToHtml, wrapHtml } from './service.js';
import { cleanEmailHtml } from './html.js';
import { badRequest, HttpError, notFound } from '../../shared/errors.js';
import { normalizeEmail } from '../../shared/phone.js';
import { stripNul } from '../intake/parse.js';

export type MailView = 'inbox' | 'sent' | 'starred' | 'archived';

/** One conversation in the Mail list: everything with one lead, or with one address that is not a lead. */
export interface MailThread {
  key: string; lead_id: string | null; addr: string; name: string; subject: string; snippet: string;
  direction: 'in' | 'out'; last_at: Date; count: number; has_files: boolean; unread: boolean; starred: boolean; pinned: boolean; archived: boolean;
}
export interface MailMessage {
  id: string; direction: 'in' | 'out'; message_id: string | null; from_name: string; from_addr: string; to_addrs: string;
  subject: string; text_body: string; html_body: string | null; files: { name: string; size: number }[];
  sent_by: string | null; created_at: Date; can_download: boolean;
}

/** How far back the first copy goes, and how many emails one round copies (the next round, a minute later, goes on). */
const COPY_DAYS = 90;
const PER_ROUND = 200;

/**
 * The Mail page: a copy of the project's mailbox (Inbox and Sent) together with the emails on leads.
 * The copy only shows mail. Leads, AI drafts and Replies keep working from the emails module's own `emails`.
 */
export class MailService {
  constructor(private sql: Sql, private email: EmailService, private leads: LeadsService, private transport: MailTransport,
    private log: (msg: string, err?: unknown) => void = (m, e) => console.error(m, e ?? '')) {}

  // ---- the copy ----
  /** Copies new mail first, then older mail (newest first) until COPY_DAYS back. Returns how many were copied. */
  sync(projectId: string): Promise<number> {
    // one copy at a time per project: the timer and "Check mail" would otherwise save the same email twice
    let run = this.running.get(projectId);
    if (!run) {
      run = this.copy(projectId).finally(() => this.running.delete(projectId));
      this.running.set(projectId, run);
    }
    return run;
  }
  private running = new Map<string, Promise<number>>();

  private async copy(projectId: string): Promise<number> {
    const box = await this.email.row(projectId);
    if (!box?.enabled) return 0;
    const own = normalizeEmail(box.email);
    let n = 0;
    for (const folder of ['inbox', 'sent'] as const) {
      let validity = '';
      let last = 0;
      const since = new Date(Date.now() - COPY_DAYS * 86400_000);
      await this.transport.copyFolder(this.email.imap(box), folder, since, async (v, uids) => {
        validity = v;
        const [f] = await this.sql<{ uid_validity: string; low_uid: string; last_uid: string }[]>`
          select * from mailbox_folders where project_id = ${projectId} and folder = ${folder}`;
        const known = f?.uid_validity === v;
        last = known ? Number(f.last_uid) : Math.max(0, ...uids);
        const low = known ? Number(f.low_uid) : last + 1;
        if (!known) {
          await this.sql`insert into mailbox_folders (project_id, folder, uid_validity, low_uid, last_uid)
            values (${projectId}, ${folder}, ${v}, ${low}, ${last})
            on conflict (project_id, folder) do update set uid_validity = excluded.uid_validity, low_uid = excluded.low_uid, last_uid = excluded.last_uid`;
        }
        const sorted = [...uids].sort((a, b) => a - b);
        return [...sorted.filter((u) => u > last), ...sorted.filter((u) => u < low).reverse()].slice(0, PER_ROUND);
      }, async (m) => {
        try {
          await this.save(projectId, folder, validity, own, m);
          n++;
        } catch (e) { this.log(`Could not copy ${folder} email uid ${m.uid} of project ${projectId}`, e); }
        await (m.uid > last
          ? this.sql`update mailbox_folders set last_uid = greatest(last_uid, ${m.uid}) where project_id = ${projectId} and folder = ${folder}`
          : this.sql`update mailbox_folders set low_uid = least(low_uid, ${m.uid}) where project_id = ${projectId} and folder = ${folder}`);
      });
    }
    return n;
  }

  async syncAll(): Promise<void> {
    const rows = await this.sql<{ project_id: string }[]>`select project_id from project_mailboxes where enabled`;
    for (const r of rows) await this.sync(r.project_id).catch((e) => this.log(`Mailbox copy failed for project ${r.project_id}`, e));
  }

  private async save(projectId: string, folder: MailFolder, validity: string, own: string | null, mail: FolderMail) {
    const m = stripNul(mail);
    const from = m.fromAddr.split(',')[0].trim().toLowerCase();
    // the CRM's hidden copies of what it sent land in the Inbox; they are sent mail
    const direction = folder === 'sent' || (own && from === own) ? 'out' : 'in';
    const addr = direction === 'in' ? from : m.toAddrs.split(',')[0].trim().toLowerCase();
    if (m.messageId) {
      // known already: sent from the CRM, in both folders, or the server renumbered its mail
      const known = await this.sql`update mailbox_messages set folder = ${folder}, uid_validity = ${validity}, uid = ${m.uid}, files = ${this.sql.json(m.files)}
        where id = (select id from mailbox_messages where project_id = ${projectId} and message_id = ${m.messageId} limit 1) returning id`;
      if (known.length) return;
    }
    await this.sql`insert into mailbox_messages (project_id, direction, folder, uid_validity, uid, message_id, in_reply_to, refs, addr,
        from_name, from_addr, to_addrs, subject, text_body, html_body, files, read_at, created_at)
      values (${projectId}, ${direction}, ${folder}, ${validity}, ${m.uid}, ${m.messageId}, ${m.inReplyTo}, ${m.references}, ${addr || '(unknown)'},
        ${m.fromName}, ${m.fromAddr}, ${m.toAddrs}, ${m.subject}, ${m.text.slice(0, 200_000)}, ${m.html && m.html.length < 1_000_000 ? m.html : null},
        ${this.sql.json(m.files)}, ${direction === 'out' || m.seen ? new Date() : null}, ${m.date})
      on conflict do nothing`;
  }

  // ---- the list ----
  async threads(projectId: string, f: { view: MailView; q?: string; mineFor?: string; limit: number }): Promise<{ threads: MailThread[]; more: boolean }> {
    const sql = this.sql;
    const like = f.q?.trim() ? `%${f.q.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
    const rows = await sql<MailThread[]>`
      with msgs as (
        select e.lead_id, l.email as addr, '' as from_name, e.direction, e.subject, e.text_body, e.created_at, e.created_at as saved_at,
          false as unread, jsonb_array_length(e.attachments) > 0 as has_files,
          e.direction = 'out' and e.open_token is not null as tracked, e.opened_at
        from emails e join leads l on l.id = e.lead_id where e.project_id = ${projectId}
        union all
        select l.id, m.addr, case when m.direction = 'in' then m.from_name else '' end, m.direction, m.subject, m.text_body, m.created_at, m.saved_at,
          m.read_at is null, jsonb_array_length(m.files) > 0, false, null
        from mailbox_messages m
        left join lateral (select id from leads where project_id = m.project_id and email = m.addr order by created_at desc limit 1) l on true
        where m.project_id = ${projectId} and m.hidden_at is null
          and not exists (select 1 from emails e where e.project_id = m.project_id and e.message_id = m.message_id and e.lead_id is not null)
      ), t as (
        select coalesce(lead_id::text, addr) as key, lead_id, max(addr) as addr, count(*)::int as count, bool_or(has_files) as has_files,
          bool_or(unread) as copy_unread, bool_or(direction = 'in') as has_in, bool_or(direction = 'out') as has_out,
          max(saved_at) filter (where direction = 'in') as last_in_saved,
          (array_agg(from_name order by created_at desc) filter (where from_name <> ''))[1] as from_name,
          (array_agg(json_build_object('subject', subject, 'snippet', left(text_body, 300), 'direction', direction, 'at', created_at,
              'tracked', tracked, 'opened_at', opened_at) order by created_at desc)
            ${f.view === 'sent' ? sql`filter (where direction = 'out')` : sql``})[1] as last,
          max(created_at) ${f.view === 'sent' ? sql`filter (where direction = 'out')` : sql``} as last_at
          ${like ? sql`, bool_or(subject ilike ${like} or text_body ilike ${like} or addr ilike ${like} or from_name ilike ${like}) as hit` : sql``}
        from msgs group by 1, 2
      ), x as (
        select t.*, coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), t.from_name, t.addr) as name, l.assigned_to,
          case when t.lead_id is not null then l.email_unread else t.copy_unread end as unread,
          coalesce(l.email_starred, mt.starred, false) as starred, coalesce(l.email_pinned, mt.pinned, false) as pinned,
          case when t.lead_id is not null then l.email_archived_at is not null
            else mt.archived_at is not null and (t.last_in_saved is null or t.last_in_saved <= mt.archived_at) end as archived
        from t left join leads l on l.id = t.lead_id
        left join mail_threads mt on t.lead_id is null and mt.project_id = ${projectId} and mt.addr = t.addr
      )
      select key, lead_id, addr, name, last->>'subject' as subject, regexp_replace(last->>'snippet', '\\s+', ' ', 'g') as snippet,
        last->>'direction' as direction, (last->>'tracked')::boolean as tracked, (last->>'opened_at')::timestamptz as opened_at, last_at, count, has_files, unread, starred, pinned, archived
      from x
      where ${{ inbox: sql`has_in and not archived`, sent: sql`has_out`, starred: sql`starred`, archived: sql`archived` }[f.view]}
        ${like ? sql`and (hit or name ilike ${like})` : sql``}
        ${f.mineFor ? sql`and assigned_to = ${f.mineFor}` : sql``}
      order by pinned desc, last_at desc, key limit ${f.limit + 1}`;
    return { threads: rows.slice(0, f.limit), more: rows.length > f.limit };
  }

  /** Copied emails with this address that are not already on a lead (those show in the lead's own conversation). */
  async messages(projectId: string, addr: string): Promise<MailMessage[]> {
    return this.sql<MailMessage[]>`select id, direction, message_id, from_name, from_addr, to_addrs, subject, text_body, html_body, files,
        sent_by, created_at, uid is not null as can_download
      from mailbox_messages m
      where project_id = ${projectId} and addr = ${addr.toLowerCase()} and hidden_at is null
        and not exists (select 1 from emails e where e.project_id = m.project_id and e.message_id = m.message_id and e.lead_id is not null)
      order by created_at, id`;
  }

  async thread(projectId: string, addr: string) {
    const [flags] = await this.sql<{ starred: boolean; pinned: boolean }[]>`
      select starred, pinned from mail_threads where project_id = ${projectId} and addr = ${addr.toLowerCase()}`;
    const messages = await this.messages(projectId, addr);
    // still under "Not in leads": a lead can be made from it
    const [un] = await this.sql<{ id: string }[]>`select e.id from emails e join mailbox_messages m
        on m.project_id = e.project_id and m.message_id = e.message_id
      where m.project_id = ${projectId} and m.addr = ${addr.toLowerCase()} and e.lead_id is null and e.direction = 'in' and e.reviewed_at is null
      order by e.created_at desc limit 1`;
    return { messages, starred: flags?.starred ?? false, pinned: flags?.pinned ?? false, unmatchedEmailId: un?.id ?? null };
  }

  /** Files that came with the emails on a lead, by the id of the email they belong to. */
  async leadFiles(leadId: string) {
    return this.sql<{ email_id: string; id: string; files: { name: string; size: number }[] }[]>`
      select e.id as email_id, m.id, m.files from emails e join mailbox_messages m on m.project_id = e.project_id and m.message_id = e.message_id
      where e.lead_id = ${leadId} and e.direction = 'in' and m.uid is not null and jsonb_array_length(m.files) > 0`;
  }

  // ---- marks (a lead's are set through its conversation), for people who are not leads ----
  async setThread(projectId: string, addrIn: string, f: { starred?: boolean; pinned?: boolean; archived?: boolean; unread?: boolean }) {
    const addr = addrIn.toLowerCase();
    const sql = this.sql;
    if (f.starred !== undefined || f.pinned !== undefined || f.archived !== undefined) {
      await sql`insert into mail_threads (project_id, addr, starred, pinned, archived_at)
        values (${projectId}, ${addr}, ${f.starred ?? false}, ${f.pinned ?? false}, ${f.archived ? sql`now()` : null})
        on conflict (project_id, addr) do update set starred = ${f.starred ?? sql`mail_threads.starred`}, pinned = ${f.pinned ?? sql`mail_threads.pinned`},
          archived_at = ${f.archived === undefined ? sql`mail_threads.archived_at` : f.archived ? sql`now()` : null}`;
    }
    if (f.unread === false) await sql`update mailbox_messages set read_at = now() where project_id = ${projectId} and addr = ${addr} and read_at is null`;
    if (f.unread) {
      await sql`update mailbox_messages set read_at = null where id = (select id from mailbox_messages
        where project_id = ${projectId} and addr = ${addr} and direction = 'in' and hidden_at is null order by created_at desc limit 1)`;
    }
  }

  /** Takes the conversation out of the CRM. The mailbox keeps it. */
  async deleteThread(projectId: string, addr: string): Promise<number> {
    const rows = await this.sql`update mailbox_messages set hidden_at = now()
      where project_id = ${projectId} and addr = ${addr.toLowerCase()} and hidden_at is null returning id`;
    return rows.length;
  }

  // ---- files and sending ----
  async projectOf(messageId: string): Promise<string | null> {
    const [m] = await this.sql<{ project_id: string }[]>`select project_id from mailbox_messages where id = ${messageId}`;
    return m?.project_id ?? null;
  }

  /** A file that came with an email. It stays in the mailbox and is fetched from there when someone opens it. */
  async file(messageId: string, index: number) {
    const [m] = await this.sql<{ project_id: string; folder: MailFolder; uid_validity: string; uid: string | null }[]>`
      select project_id, folder, uid_validity, uid from mailbox_messages where id = ${messageId}`;
    const box = m && await this.email.row(m.project_id);
    if (!box || m.uid === null) throw notFound('File not found');
    let file: { filename: string; content: Buffer } | null;
    try { file = await this.transport.fetchFile(this.email.imap(box), m.folder, m.uid_validity, Number(m.uid), index); }
    catch (e) { throw new HttpError(502, `The mailbox did not answer: ${(e as Error).message}`); }
    if (!file) throw notFound('This file is no longer in the mailbox');
    return file;
  }

  /**
   * Sends an email from the project's mailbox to anyone. To a lead it goes the lead's way (timeline, stage, tracking);
   * to other people it is only kept in the copy of the mailbox.
   */
  async send(projectId: string, userId: string, msg: { to: string; subject: string; text: string; html: string | null; replyToId?: string | null;
    files: Attachment[]; signatureFor: (lead: Awaited<ReturnType<LeadsService['findByEmail']>>) => Promise<{ text: string; html: string }> }) {
    const to = [...new Set(msg.to.split(/[,;]/).map((x) => x.trim()).filter(Boolean).map((x) => {
      const e = normalizeEmail(x);
      if (!e) throw badRequest(`"${x}" is not an email address`);
      return e;
    }))];
    if (!to.length) throw badRequest('Add who the email is for');
    if (to.length > 10) throw badRequest('Up to 10 people can get one email');
    const lead = to.length === 1 ? await this.leads.findByEmail(projectId, to[0]) : null;
    const signature = await msg.signatureFor(lead);
    if (lead?.email === to[0]) {
      await this.email.sendToLead(lead, userId, { subject: msg.subject, text: msg.text, html: msg.html, signature, attachments: msg.files });
      return { key: lead.id, leadId: lead.id as string | null };
    }
    const box = await this.email.row(projectId);
    if (!box?.enabled) throw badRequest('This project has no mailbox set up');
    if (msg.files.reduce((n, f) => n + f.content.length, 0) > MAX_ATTACHMENT_BYTES) throw badRequest('The files are over 10 MB together. Remove some.');
    let inReplyTo: string | undefined;
    let references: string | undefined;
    if (msg.replyToId) {
      const [p] = await this.sql<{ message_id: string | null; refs: string }[]>`select message_id, refs from mailbox_messages
        where id = ${msg.replyToId} and project_id = ${projectId}`;
      if (p?.message_id) { inReplyTo = p.message_id; references = [p.refs, p.message_id].filter(Boolean).join(' '); }
    }
    const body = msg.html ? wrapHtml(cleanEmailHtml(msg.html)) : textToHtml(msg.text);
    const text = signature.text.trim() ? `${msg.text}\n\n${signature.text.trim()}` : msg.text;
    const html = signature.html ? `${body}<br>${signature.html}` : body;
    let messageId: string;
    try {
      ({ messageId } = await this.transport.send(this.email.smtp(box), {
        from: box.from_name ? `"${box.from_name.replace(/"/g, '')}" <${box.email}>` : box.email,
        // like emails to leads: a copy to the project's own mailbox
        to: to.join(', '), bcc: box.email, subject: msg.subject, text, html, inReplyTo, references,
        attachments: msg.files.map((f) => ({ filename: f.filename, content: f.content, contentType: f.contentType })),
      }));
    } catch (e) {
      throw new HttpError(502, `The email could not be sent: ${(e as Error).message || 'mail server error'}`);
    }
    await this.sql`insert into mailbox_messages (project_id, direction, message_id, in_reply_to, refs, addr, from_name, from_addr, to_addrs,
        subject, text_body, html_body, files, read_at, sent_by, created_at)
      values (${projectId}, 'out', ${messageId}, ${inReplyTo ?? null}, ${references ?? ''}, ${to[0]}, ${box.from_name}, ${box.email}, ${to.join(', ')},
        ${msg.subject}, ${text}, ${html}, ${this.sql.json(msg.files.map((f) => ({ name: f.filename, size: f.content.length })))}, now(), ${userId}, now())`;
    return { key: to[0], leadId: null };
  }
}
