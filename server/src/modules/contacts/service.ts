import type { Sql } from '../../db.js';
import { badRequest } from '../../shared/errors.js';
import { normalizeEmail, normalizePhone } from '../../shared/phone.js';

/** A contact card: who the person is and how to reach them, plus one comment. Nothing else from the lead. */
export interface Contact {
  id: string; project_id: string; first_name: string; last_name: string; email: string | null; phone: string | null;
  comment: string; created_by: string | null; created_at: string; updated_at: string;
}

export interface ContactInput { first_name?: string; last_name?: string; email?: string | null; phone?: string | null; comment?: string }

export class ContactsService {
  constructor(private sql: Sql) {}

  /** Cleans the fields and checks there is something to save. Email and phone are stored like leads store them. */
  private clean(input: ContactInput, current?: Contact) {
    const pick = <K extends keyof ContactInput>(k: K) => (input[k] !== undefined ? input[k] : current?.[k]);
    const email = pick('email');
    const phone = pick('phone');
    const out = {
      first_name: (pick('first_name') ?? '').trim(),
      last_name: (pick('last_name') ?? '').trim(),
      email: email ? normalizeEmail(email) : null,
      phone: phone ? normalizePhone(phone) : null,
      comment: pick('comment') ?? '',
    };
    if (email && !out.email) throw badRequest('That email does not look right');
    if (phone && !out.phone) throw badRequest('Phone needs 10 digits');
    if (!out.first_name && !out.last_name && !out.email && !out.phone) throw badRequest('Add a name, email or phone');
    return out;
  }

  /** The project's contacts by name. q matches name, email or phone. */
  async list(projectId: string, q = ''): Promise<Contact[]> {
    const term = q.trim().toLowerCase();
    const digits = term.replace(/\D/g, '');
    if (!term) {
      return this.sql<Contact[]>`select * from contacts where project_id = ${projectId}
        order by lower(nullif(last_name, '')) nulls last, lower(first_name), created_at`;
    }
    const like = `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    return this.sql<Contact[]>`select * from contacts where project_id = ${projectId} and (
        lower(first_name || ' ' || last_name) like ${like} or lower(last_name || ' ' || first_name) like ${like}
        or coalesce(email, '') like ${like} or comment ilike ${like}
        or (${digits.length >= 3} and coalesce(phone, '') like ${'%' + digits + '%'}))
      order by lower(nullif(last_name, '')) nulls last, lower(first_name), created_at`;
  }

  async get(id: string): Promise<Contact | null> {
    return (await this.sql<Contact[]>`select * from contacts where id = ${id}`)[0] ?? null;
  }

  /** The contact for each of these phones (10 digits), for naming callers. */
  async byPhones(projectId: string, phones: string[]): Promise<Map<string, Contact>> {
    if (!phones.length) return new Map();
    const rows = await this.sql<Contact[]>`select distinct on (phone) * from contacts
      where project_id = ${projectId} and phone in ${this.sql(phones)} order by phone, updated_at desc`;
    return new Map(rows.map((c) => [c.phone!, c]));
  }

  /** A contact in the project with this email or phone, so a lead isn't saved twice. */
  async findMatch(projectId: string, email: string | null | undefined, phone: string | null | undefined): Promise<Contact | null> {
    const e = normalizeEmail(email);
    const p = normalizePhone(phone);
    if (!e && !p) return null;
    return (await this.sql<Contact[]>`select * from contacts where project_id = ${projectId}
      and ((${e}::text is not null and email = ${e}) or (${p}::text is not null and phone = ${p}))
      order by created_at limit 1`)[0] ?? null;
  }

  async create(projectId: string, input: ContactInput, userId: string | null): Promise<Contact> {
    const c = this.clean(input);
    return (await this.sql<Contact[]>`insert into contacts (project_id, first_name, last_name, email, phone, comment, created_by)
      values (${projectId}, ${c.first_name}, ${c.last_name}, ${c.email}, ${c.phone}, ${c.comment}, ${userId}) returning *`)[0];
  }

  async update(current: Contact, input: ContactInput): Promise<Contact> {
    const c = this.clean(input, current);
    return (await this.sql<Contact[]>`update contacts set first_name = ${c.first_name}, last_name = ${c.last_name},
      email = ${c.email}, phone = ${c.phone}, comment = ${c.comment}, updated_at = now()
      where id = ${current.id} returning *`)[0];
  }

  async remove(id: string) {
    await this.sql`delete from contacts where id = ${id}`;
  }
}
