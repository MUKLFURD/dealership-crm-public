import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { LeadsService, InquiryContact } from '../leads/service.js';

/**
 * Turns whatever a website form or lead provider sends into a contact.
 * Accepts common field names (first_name / firstName / fname, etc.) and a single "name" field.
 */
export function extractContact(raw: Record<string, unknown>): InquiryContact {
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || typeof v === 'object') continue;
    flat[k.toLowerCase().replace(/[^a-z]/g, '')] = String(v).trim();
  }
  const pick = (...keys: string[]) => keys.map((k) => flat[k]).find((v) => v) ?? '';
  let firstName = pick('firstname', 'fname', 'first', 'givenname');
  let lastName = pick('lastname', 'lname', 'last', 'surname', 'familyname');
  const full = pick('name', 'fullname', 'customername');
  if (!firstName && !lastName && full) {
    const parts = full.split(/\s+/);
    firstName = parts.shift() ?? '';
    lastName = parts.join(' ');
  }
  const vehicle = pick('vehicle', 'vehicleinterest', 'car', 'model', 'stock', 'vin', 'interest')
    || [pick('year'), pick('make'), pick('vehiclemodel')].filter(Boolean).join(' ');
  return {
    firstName, lastName,
    email: pick('email', 'emailaddress', 'mail') || null,
    phone: pick('phone', 'phonenumber', 'mobile', 'cell', 'tel', 'telephone') || null,
    source: pick('source', 'leadsource', 'provider', 'utmsource'),
    vehicleInterest: vehicle,
    message: pick('message', 'comments', 'comment', 'question', 'notes', 'body'),
    postalCode: pick('zip', 'zipcode', 'postalcode', 'postcode', 'postal'),
  };
}

/** Intake: receives inquiries from the web and hands them to leads. */
export class IntakeService {
  constructor(private sql: Sql, private events: EventBus, private leads: LeadsService) {}

  async receive(projectId: string, payload: Record<string, unknown>) {
    const contact = extractContact(payload);
    const [inq] = await this.sql<{ id: string }[]>`
      insert into inquiries (project_id, source, payload)
      values (${projectId}, ${contact.source ?? ''}, ${this.sql.json(payload as any)}) returning id`;
    await this.events.emit('inquiry.received', { inquiryId: inq.id, projectId });
    if (!contact.email && !contact.phone) return { inquiryId: inq.id, leadId: null, created: false };
    const { lead, created } = await this.leads.upsertFromInquiry(projectId, inq.id, contact);
    await this.sql`update inquiries set lead_id = ${lead.id} where id = ${inq.id}`;
    return { inquiryId: inq.id, leadId: lead.id, created };
  }
}
