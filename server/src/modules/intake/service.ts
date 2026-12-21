import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { LeadsService, InquiryContact } from '../leads/service.js';
import { flattenFields, parseIntakeBody, stripNul } from './parse.js';
import { periodSince, type Period } from '../../shared/period.js';

/**
 * Turns whatever a website form or lead provider sends into a contact.
 * Accepts common field names (first_name / firstName / fname, your-email, Phone Number...), a single "name" field,
 * nested objects (lead.customer.email), field lists ([{label: "Email", value: "..."}]) and ADF leads.
 */
export function extractContact(raw: Record<string, unknown>): InquiryContact {
  const flat = flattenFields(raw);
  const keys = Object.keys(flat);
  const pick = (...names: string[]) => names.map((k) => flat[k]).find((v) => v) ?? '';
  /** First value whose key contains one of the words, skipping keys that contain any of `not`. */
  const like = (words: string[], not: string[] = []) =>
    keys.filter((k) => words.some((w) => k.includes(w)) && !not.some((w) => k.includes(w))).map((k) => flat[k]).find((v) => v) ?? '';
  let firstName = pick('firstname', 'fname', 'first', 'givenname') || like(['firstname', 'givenname']);
  let lastName = pick('lastname', 'lname', 'last', 'surname', 'familyname') || like(['lastname', 'surname', 'familyname']);
  const full = pick('name', 'fullname', 'customername', 'yourname', 'contactname')
    || like(['name'], ['user', 'company', 'business', 'dealer', 'vehicle', 'car', 'file', 'page', 'form', 'site', 'make', 'model', 'first', 'last', 'field', 'source', 'provider', 'vendor', 'campaign']);
  if (!firstName && !lastName && full) {
    const parts = full.split(/\s+/);
    firstName = parts.shift() ?? '';
    lastName = parts.join(' ');
  }
  const vehicle = pick('vehicle', 'vehicleinterest', 'car', 'model', 'stock', 'vin', 'interest')
    || [pick('year'), pick('make'), pick('vehiclemodel')].filter(Boolean).join(' ')
    || like(['vehicle']);
  const anyEmail = Object.values(flat).map((v) => v.match(/[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[a-z]{2,}/i)?.[0]).find((v) => v) ?? '';
  return {
    firstName, lastName,
    email: pick('email', 'emailaddress', 'mail') || like(['email']) || anyEmail || null,
    phone: pick('phone', 'phonenumber', 'mobile', 'cell', 'tel', 'telephone') || like(['phone', 'mobile', 'cell', 'telephone']) || null,
    source: pick('source', 'leadsource', 'provider', 'utmsource'),
    vehicleInterest: vehicle,
    message: pick('message', 'comments', 'comment', 'question', 'notes', 'body') || like(['message', 'comment', 'question']),
    postalCode: pick('zip', 'zipcode', 'postalcode', 'postcode', 'postal') || like(['zip', 'postal']),
  };
}

/**
 * True when an inquiry has no way to reach the person: no email or phone, not even a badly typed one.
 * Those are kept for someone to look at instead of becoming a lead nobody can contact.
 */
export function isEmptyContact(c: InquiryContact): boolean {
  return !c.email?.trim() && !c.phone?.trim();
}

export type InquiryStatus = 'lead' | 'no_contact' | 'failed' | 'dismissed';

export interface Inquiry {
  id: string; project_id: string; lead_id: string | null; source: string; payload: Record<string, unknown>;
  raw_body: string | null; content_type: string; status: InquiryStatus; error: string | null; attempts: number;
  received_at: Date;
}

/** How long a failed inquiry keeps being retried by itself. */
const RETRY_FOR_HOURS = 72;

/**
 * Intake: receives inquiries from the web and hands them to leads.
 * The inquiry is saved first, exactly as it came, so nothing is lost if making the lead fails;
 * failed ones are retried, and ones that could not become a lead wait in the review list.
 */
export class IntakeService {
  constructor(private sql: Sql, private events: EventBus, private leads: LeadsService,
    private log: (msg: string, err?: unknown) => void = (m, e) => console.error(m, e ?? '')) {}

  /**
   * Saves one inquiry and makes (or updates) its lead.
   * body: the parsed object, or the raw text when the format was not JSON or form fields.
   */
  async receive(projectId: string, body: unknown, meta: { rawBody?: string | null; contentType?: string } = {}) {
    const payload = stripNul(parseIntakeBody(body, meta.contentType));
    const contact = extractContact(payload);
    const raw = meta.rawBody != null ? stripNul(meta.rawBody).slice(0, 1_000_000) : null;
    const [inq] = await this.sql<{ id: string }[]>`
      insert into inquiries (project_id, source, payload, raw_body, content_type, status)
      values (${projectId}, ${(contact.source ?? '').slice(0, 200)}, ${this.sql.json(payload as any)}, ${raw},
        ${(meta.contentType ?? '').slice(0, 200)}, ${isEmptyContact(contact) ? 'no_contact' : 'failed'}) returning id`;
    await this.events.emit('inquiry.received', { inquiryId: inq.id, projectId });
    if (isEmptyContact(contact)) return { inquiryId: inq.id, leadId: null, created: false, failed: false };
    return this.toLead(inq.id, projectId, contact);
  }

  /** Makes the lead for a saved inquiry. A failure is written on the inquiry so it is retried and shown. */
  private async toLead(inquiryId: string, projectId: string, contact: InquiryContact,
    opts: { addedBy?: string } = {}) {
    try {
      const { lead, created } = await this.leads.upsertFromInquiry(projectId, inquiryId, contact, { addedBy: opts.addedBy });
      await this.sql`update inquiries set lead_id = ${lead.id}, status = 'lead', error = null, attempts = attempts + 1
        where id = ${inquiryId}`;
      return { inquiryId, leadId: lead.id as string | null, created, failed: false };
    } catch (e) {
      this.log(`Inquiry ${inquiryId} was saved but its lead could not be made`, e);
      await this.sql`update inquiries set status = 'failed', error = ${String((e as Error)?.message ?? e).slice(0, 500)},
        attempts = attempts + 1 where id = ${inquiryId}`.catch(() => {});
      if (opts.addedBy) throw e;
      return { inquiryId, leadId: null, created: false, failed: true };
    }
  }

  /** Tries again every inquiry whose lead could not be made (a database hiccup, a restart). */
  async retryFailed(): Promise<number> {
    const rows = await this.sql<Inquiry[]>`select * from inquiries where status = 'failed' and lead_id is null
      and received_at > now() - make_interval(hours => ${RETRY_FOR_HOURS})
      and received_at < now() - interval '2 minutes' order by received_at limit 100`;
    let n = 0;
    for (const r of rows) {
      const c = extractContact(r.payload);
      if (isEmptyContact(c)) {
        await this.sql`update inquiries set status = 'no_contact' where id = ${r.id}`;
        continue;
      }
      if ((await this.toLead(r.id, r.project_id, c)).leadId) n++;
    }
    return n;
  }

  async get(id: string): Promise<Inquiry | null> {
    const [r] = await this.sql<Inquiry[]>`select * from inquiries where id = ${id}`;
    return r ?? null;
  }

  /**
   * A project's inquiries, newest first, with what the CRM read from each.
   * period: the shared date filter, by when it was received.
   * review: only the ones that are not a lead (no contact details, failed, or their lead was deleted).
   */
  async list(projectId: string, f: { review?: boolean; period?: Period; limit?: number } = {}) {
    const sql = this.sql;
    const since = f.period ? await periodSince(sql, f.period) : null;
    const rows = await sql<Inquiry[]>`select * from inquiries where project_id = ${projectId}
      ${f.review ? sql`and lead_id is null and status <> 'dismissed'` : sql``}
      ${since ? sql`and received_at >= ${since}` : sql``}
      order by received_at desc limit ${Math.min(f.limit ?? 500, 2000)}`;
    return rows.map((r) => ({
      id: r.id, received_at: r.received_at, source: r.source, lead_id: r.lead_id, error: r.error,
      // a lead that was deleted leaves its inquiry without a lead
      status: r.lead_id ? 'lead' : r.status === 'lead' ? 'lead_deleted' : r.status,
      contact: extractContact(r.payload), payload: r.payload, raw_body: r.raw_body, content_type: r.content_type,
    }));
  }

  async reviewCount(projectId: string): Promise<number> {
    const [{ n }] = await this.sql<{ n: number }[]>`select count(*)::int as n from inquiries
      where project_id = ${projectId} and lead_id is null and status <> 'dismissed'`;
    return n;
  }

  /** Someone made a lead from an inquiry by hand, fixing the details the CRM could not read. */
  async makeLead(inq: Inquiry, by: string, c: InquiryContact) {
    if (inq.lead_id) return { inquiryId: inq.id, leadId: inq.lead_id, created: false, failed: false };
    return this.toLead(inq.id, inq.project_id, c, { addedBy: by });
  }

  async dismiss(id: string) {
    await this.sql`update inquiries set status = 'dismissed' where id = ${id} and lead_id is null`;
  }
}
