import type { Sql } from '../../db.js';
import { type Attachment, MAX_ATTACHMENT_BYTES } from './service.js';
import { cleanEmailHtml, htmlToText } from './html.js';
import { badRequest, notFound } from '../../shared/errors.js';

export interface DraftFile { id: string; name: string; size: number }
export interface SavedDraft {
  id: string; lead_id: string | null; thread_addr: string | null; ai_draft_id: string | null;
  /** The lead's name, or who it is for. Empty when nobody is filled in yet. */
  name: string; to_addrs: string; subject: string; html: string; snippet: string;
  photo_ids: string[]; uploads: { id: string; file_name: string; size_bytes: number }[]; files: DraftFile[]; updated_at: Date;
}
export interface DraftInput {
  leadId: string | null; threadAddr: string | null; aiDraftId: string | null; to: string; subject: string; html: string;
  photoIds: string[]; uploads: SavedDraft['uploads'];
}

/** Emails a user started and has not sent. Everyone sees only their own. */
export class SavedDraftsService {
  constructor(private sql: Sql) {}

  async list(projectId: string, userId: string): Promise<SavedDraft[]> {
    const rows = await this.sql<Omit<SavedDraft, 'snippet'>[]>`
      select d.id, d.lead_id, d.thread_addr, d.ai_draft_id, d.to_addrs, d.subject, d.html_body as html, d.photo_ids, d.uploads, d.updated_at,
        coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), l.email,
          (select m.from_name from mailbox_messages m where m.project_id = d.project_id and m.addr = d.thread_addr and m.direction = 'in' and m.from_name <> ''
            order by m.created_at desc limit 1), d.thread_addr, d.to_addrs) as name,
        coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.file_name, 'size', f.size_bytes) order by f.created_at, f.id)
          from mail_draft_files f where f.draft_id = d.id), '[]') as files
      from mail_drafts d left join leads l on l.id = d.lead_id
      where d.project_id = ${projectId} and d.user_id = ${userId}
      order by d.updated_at desc, d.id`;
    return rows.map((r) => ({ ...r, snippet: htmlToText(r.html).replace(/\s+/g, ' ').slice(0, 200) }));
  }

  /** Saves the draft under the id the browser gave it. A conversation has one draft per user: the last one saved. */
  async save(projectId: string, userId: string, id: string, d: DraftInput): Promise<void> {
    const addr = d.threadAddr?.toLowerCase() ?? null;
    await this.sql.begin(async (tx) => {
      const rows = await tx`insert into mail_drafts (id, project_id, user_id, lead_id, thread_addr, ai_draft_id, to_addrs, subject, html_body, photo_ids, uploads)
        values (${id}, ${projectId}, ${userId}, ${d.leadId}, ${addr}, ${d.aiDraftId}, ${d.to}, ${d.subject}, ${cleanEmailHtml(d.html)},
          ${tx.json(d.photoIds)}, ${tx.json(d.uploads)})
        on conflict (id) do update set ai_draft_id = excluded.ai_draft_id, to_addrs = excluded.to_addrs, subject = excluded.subject,
          html_body = excluded.html_body, photo_ids = excluded.photo_ids, uploads = excluded.uploads, updated_at = now()
        where mail_drafts.user_id = ${userId} and mail_drafts.project_id = ${projectId}
        returning id`;
      if (!rows.length) throw notFound('Draft not found');
      if (d.leadId) await tx`delete from mail_drafts where user_id = ${userId} and lead_id = ${d.leadId} and id <> ${id}`;
      else if (addr) await tx`delete from mail_drafts where user_id = ${userId} and project_id = ${projectId} and thread_addr = ${addr} and id <> ${id}`;
    });
  }

  /** Deleting one that is already gone is fine. */
  async remove(projectId: string, userId: string, id: string): Promise<void> {
    await this.sql`delete from mail_drafts where id = ${id} and user_id = ${userId} and project_id = ${projectId}`;
  }

  async addFiles(projectId: string, userId: string, id: string, files: Attachment[]): Promise<DraftFile[]> {
    return this.sql.begin(async (tx) => {
      const [d] = await tx`select id from mail_drafts where id = ${id} and user_id = ${userId} and project_id = ${projectId} for update`;
      if (!d) throw notFound('Draft not found');
      const [{ used }] = await tx<{ used: number }[]>`select coalesce(sum(size_bytes), 0)::int as used from mail_draft_files where draft_id = ${id}`;
      if (used + files.reduce((n, f) => n + f.content.length, 0) > MAX_ATTACHMENT_BYTES) throw badRequest('The files are over 10 MB together. Remove some.');
      const out: DraftFile[] = [];
      for (const f of files) {
        const [r] = await tx<DraftFile[]>`insert into mail_draft_files (draft_id, file_name, mime, size_bytes, content)
          values (${id}, ${f.filename}, ${f.contentType}, ${f.content.length}, ${f.content}) returning id, file_name as name, size_bytes as size`;
        out.push(r);
      }
      return out;
    });
  }

  async removeFile(projectId: string, userId: string, id: string, fileId: string): Promise<void> {
    await this.sql`delete from mail_draft_files where id = ${fileId} and draft_id =
      (select id from mail_drafts where id = ${id} and user_id = ${userId} and project_id = ${projectId})`;
  }

  /** The draft's files, to send. Every one the user saw on the email must be there. */
  async attachments(projectId: string, userId: string, id: string, fileIds: string[]): Promise<Attachment[]> {
    if (!fileIds.length) return [];
    const rows = await this.sql<{ file_name: string; mime: string; content: Buffer }[]>`
      select f.file_name, f.mime, f.content from mail_draft_files f join mail_drafts d on d.id = f.draft_id
      where d.id = ${id} and d.user_id = ${userId} and d.project_id = ${projectId} and f.id in ${this.sql(fileIds)} order by f.created_at, f.id`;
    if (rows.length !== new Set(fileIds).size) throw badRequest('A file on this email is no longer there. Remove it and attach it again.');
    return rows.map((f) => ({ filename: f.file_name, content: f.content, contentType: f.mime }));
  }
}
