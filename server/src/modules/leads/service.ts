import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { CoreService, User } from '../core/service.js';
import { formatPhone, normalizeEmail, normalizePhone } from '../../shared/phone.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { dayOf, emailFollowUpDue, followUp, type FollowUp, type FollowUpFacts } from './followup.js';
import { BUSINESS_TZ, periodSince, type MetricsBy, type Period } from '../../shared/period.js';

export type LeadStatus = 'new' | 'working' | 'potential' | 'deal' | 'sold' | 'lost';
export const LEAD_STATUSES: LeadStatus[] = ['new', 'working', 'potential', 'deal', 'sold', 'lost'];
/** Most leads one list call returns: the leads page asks for all of a project's leads at once. */
export const LIST_MAX = 5000;
const OPEN_STATUSES: LeadStatus[] = ['new', 'working', 'potential', 'deal'];

export interface Lead {
  id: string; project_id: string; first_name: string; last_name: string;
  email: string | null; phone: string | null; status: LeadStatus; assigned_to: string | null;
  source: string; vehicle_interest: string; is_spam: boolean;
  created_at: Date; last_activity_at: Date;
  answered_phone_at: Date | null; email_opened_at: Date | null;
  /** The email conversation, marked like in a mail client. */
  email_starred: boolean; email_pinned: boolean; email_unread: boolean; email_archived_at: Date | null;
  /** 'YYYY-MM-DD', for sold leads */
  pickup_date: string | null; delivery_date: string | null;
  postal_code: string;
  /** How the lead came in. */
  channel: LeadChannel;
  /** Notes typed straight into the leads list: a general comment and one per follow-up day. */
  comment: string; day1_note: string; day2_note: string; day3_note: string; day4_note: string; day5_note: string;
  /** When each day note was last written; null while the note is empty. */
  day1_note_at: Date | null; day2_note_at: Date | null; day3_note_at: Date | null; day4_note_at: Date | null; day5_note_at: Date | null;
  /** Set when an existing lead sends a new request; the list shows it on top, marked, until dismissed or emailed. */
  returned_at: Date | null;
  /** "Sent" tick in the leads list: set when the first email goes out, or by hand. */
  email_sent_at: Date | null;
  /** The customer's message as corrected by hand; null means show the latest inquiry. */
  message_edit: string | null;
  /** The day someone took it off the Follow-up list, 'YYYY-MM-DD'; it is off for that day. */
  followup_off_on: string | null;
}
export type LeadChannel = 'request' | 'email' | 'call';

export interface LeadTodo {
  id: string; lead_id: string; text: string; due_date: string | null;
  done_at: Date | null; done_by: string | null; created_by: string | null; created_at: Date;
}

export interface LeadEvent {
  id: number; lead_id: string; kind: string; body: Record<string, unknown>;
  user_id: string | null; created_at: Date;
}

export interface InquiryContact {
  firstName?: string; lastName?: string; email?: string | null; phone?: string | null;
  source?: string; vehicleInterest?: string; message?: string; postalCode?: string;
}

export interface DealMetrics {
  /** by project; null: all projects together */ project_id?: string | null; /** by user; null: nobody */ user_id?: string | null;
  sold: number; /** right now, not in the period */ active_deals: number; new_deals: number;
  lost: number; /** lost after being an ongoing deal */ lost_deals: number; /** median */ seconds_to_sell: number | null;
}

/** A lead someone adds by hand (from an email or a phone call). */
export interface ManualLead {
  channel: 'email' | 'call'; first_name?: string; last_name?: string; email?: string | null; phone?: string | null;
  vehicle_interest?: string; message?: string; postal_code?: string;
}

/** Leads: the lead record and its timeline. Leads belong to a project; everyone in the project works them. */
export class LeadsService {
  constructor(private sql: Sql, private events: EventBus, private core: CoreService) {}

  async get(id: string): Promise<Lead | null> {
    const [l] = await this.sql<Lead[]>`select * from leads where id = ${id}`;
    return l ?? null;
  }

  async getMany(ids: string[]): Promise<Lead[]> {
    if (!ids.length) return [];
    return this.sql<Lead[]>`select * from leads where id in ${this.sql(ids)}`;
  }

  async getForUser(user: User, id: string): Promise<Lead> {
    const lead = await this.get(id);
    if (!lead || !(await this.core.canAccessProject(user, lead.project_id))) throw notFound('Lead not found');
    return lead;
  }

  async list(user: User, f: { projectId?: string; status?: LeadStatus; assignedTo?: string; q?: string;
    spam?: boolean; /** everything but lost leads (a returning lead shows even if lost) */ open?: boolean;
    /** created: a fixed order, newest lead first, that edits and emails don't change, with the rows this user dragged in their place (the leads page). Default: latest activity first. */
    order?: 'activity' | 'created'; limit?: number; offset?: number }) {
    const ids = await this.core.projectIdsFor(user);
    if (ids.length === 0) return { leads: [], total: 0 };
    if (f.projectId && !ids.includes(f.projectId)) return { leads: [], total: 0 };
    const sql = this.sql;
    const q = f.q?.trim();
    const qDigits = q?.replace(/\D/g, '');
    const where = sql`
      where true
      ${f.projectId ? sql`and project_id = ${f.projectId}` : sql`and project_id in ${sql(ids)}`}
      ${f.status ? sql`and status = ${f.status}` : sql``}
      ${f.open ? sql`and (status <> 'lost' or returned_at is not null)` : sql``}
      ${f.assignedTo ? sql`and assigned_to = ${f.assignedTo}` : sql``}
      and is_spam = ${f.spam ?? false}
      ${q ? sql`and (
          (first_name || ' ' || last_name) ilike ${'%' + q + '%'}
          or email ilike ${'%' + q + '%'}
          ${qDigits && qDigits.length >= 3 ? sql`or phone like ${'%' + qDigits + '%'}` : sql``}
        )` : sql``}`;
    // message: what the customer wrote in their latest inquiry, for the list view
    const fixed = f.order === 'created';
    const leads = await sql<(Lead & { message: string | null; placed?: boolean; next_due: string | null })[]>`select leads.*, ${fixed ? sql`p.lead_id is not null as placed,` : sql``}
      coalesce(leads.message_edit, (select e.body->>'message' from lead_events e where e.lead_id = leads.id and e.kind = 'inquiry'
        order by e.created_at desc, e.id desc limit 1)) as message,
      (select count(*)::int from lead_todos t where t.lead_id = leads.id and t.done_at is null) as open_todos,
      (select to_char(min(t.due_date), 'YYYY-MM-DD') from lead_todos t where t.lead_id = leads.id and t.done_at is null) as next_due,
      -- newest comment on the lead (from the lead page or the list), for the list's Comment column
      (select jsonb_build_object('id', e.id, 'text', e.body->>'text', 'at', e.created_at, 'by', u.name)
        from lead_events e left join users u on u.id = e.user_id
        where e.lead_id = leads.id and e.kind = 'note' order by e.created_at desc, e.id desc limit 1) as last_comment
      from leads ${fixed ? this.placesOf(user.id) : sql``} ${where}
      order by ${fixed ? sql`k_rank, k_returned desc, k_pinned desc, k_at desc, k_tie desc, k_seq desc`
        : sql`(returned_at is not null) desc, email_pinned desc, last_activity_at desc`} limit ${Math.min(f.limit ?? 50, LIST_MAX)} offset ${f.offset ?? 0}`;
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from leads ${where}`;
    return { leads, total: n };
  }

  /** The leads to follow up today, most urgent first: potential leads on top, then by the rules in followup.ts. */
  async followUps(user: User, f: { projectId?: string; assignedTo?: string; q?: string; spam?: boolean }) {
    const { leads } = await this.list(user, { ...f, open: true, order: 'created', limit: LIST_MAX });
    if (!leads.length) return { leads: [], total: 0 };
    const facts = await this.followUpFacts(leads);
    const now = new Date();
    const due = leads.flatMap((l) => {
      const next = followUp({ ...facts.get(l.id)!, next_due: l.next_due }, now);
      return next ? [{ lead: l, next }] : [];
    });
    const rest = (l: Lead) => (l.status === 'potential' ? 0 : 1);
    due.sort((a, b) => rest(a.lead) - rest(b.lead) || a.next.level - b.next.level || a.next.sort - b.next.sort);
    return { leads: due.map(({ lead, next: { level, reason, done } }) => ({ ...lead, followup: { level, reason, done } satisfies FollowUp })), total: due.length };
  }

  /** What the follow-up rules look at, per lead (without to-dos). */
  private async followUpFacts(leads: Lead[]): Promise<Map<string, FollowUpFacts>> {
    type Row = Pick<FollowUpFacts, 'asked_at' | 'in_at' | 'spoke_at'> & { lead_id: string; notes: { text: string; at: string }[] | null; out: Date[] | null };
    const rows = await this.sql<Row[]>`
      select lead_id, max(created_at) filter (where kind = 'inquiry') as asked_at,
        max(created_at) filter (where kind in ('email_in', 'text_in') or kind = 'call' and body->>'direction' = 'in' and body->>'result' <> 'answered') as in_at,
        max(created_at) filter (where kind = 'call' and body->>'direction' = 'in' and body->>'result' = 'answered') as spoke_at,
        jsonb_agg(jsonb_build_object('text', body->>'text', 'at', created_at)) filter (where kind = 'note') as notes,
        array_agg(created_at) filter (where kind in ('email_out', 'text_out') or kind = 'call' and body->>'direction' = 'out') as out
      from lead_events where lead_id = any(${leads.map((l) => l.id)}::uuid[]) group by lead_id`;
    const byLead = new Map(rows.map((r) => [r.lead_id, r]));
    return new Map(leads.map((l) => {
      const x = byLead.get(l.id);
      const notes = [
        ...(x?.notes ?? []).map((n) => ({ text: n.text ?? '', at: new Date(n.at), day: false })),
        ...([1, 2, 3, 4, 5] as const).map((d) => ({ text: l[`day${d}_note`], at: l[`day${d}_note_at`], day: true })).filter((n) => n.text),
      ];
      return [l.id, { ...l, next_due: null, notes, out: x?.out ?? [], asked_at: x?.asked_at ?? null, in_at: x?.in_at ?? null, spoke_at: x?.spoke_at ?? null }];
    }));
  }

  /** Open leads in a project we can only email (no phone number) and that had something happen lately; archived conversations are left alone. */
  async emailOnly(projectId: string): Promise<Lead[]> {
    return this.sql<Lead[]>`select * from leads where project_id = ${projectId} and email is not null and coalesce(phone, '') = ''
      and not is_spam and status in ('new', 'working', 'potential') and email_archived_at is null
      and (status = 'potential' or last_activity_at > now() - interval '30 days')`;
  }

  /** The ones of these leads that are due a follow-up email (the rules are in followup.ts). mail: emails with them that are not on their timeline. */
  async dueFollowUpEmail(leads: Lead[], mail: Map<string, { out: Date[]; in_at: Date | null }>, now = new Date()): Promise<Lead[]> {
    if (!leads.length) return [];
    const facts = await this.followUpFacts(leads);
    return leads.filter((l) => {
      const f = facts.get(l.id)!, m = mail.get(l.id);
      return !l.is_spam && !l.email_archived_at && emailFollowUpDue({ ...f, out: [...f.out, ...(m?.out ?? [])],
        in_at: m?.in_at && +m.in_at > +(f.in_at ?? 0) ? m.in_at : f.in_at }, now);
    });
  }

  /** Takes a lead off today's Follow-up list for the whole team, or puts it back. The lead itself does not change. */
  async setFollowUpOff(user: User, id: string, off: boolean) {
    await this.getForUser(user, id);
    await this.sql`update leads set followup_off_on = ${off ? dayOf(new Date()) : null} where id = ${id}`;
  }

  /** Joins the places this user gave to leads by dragging them (p, only those that still count), and the leads table's sort key (k). */
  private placesOf(userId: string) {
    const rank = this.sql`(case leads.status when 'deal' then 0 when 'potential' then 1 else 2 end)`;
    return this.sql`
      left join lead_places p on p.lead_id = leads.id and p.user_id = ${userId} and p.was_rank = ${rank}
        and (leads.returned_at is null or leads.returned_at <= p.placed_at) and (p.was_pinned or not leads.email_pinned)
      cross join lateral (select coalesce(p.key_rank, ${rank}) as k_rank, coalesce(p.key_returned, leads.returned_at is not null) as k_returned,
        coalesce(p.key_pinned, leads.email_pinned) as k_pinned, coalesce(p.key_at, leads.created_at) as k_at,
        coalesce(p.key_tie, leads.id) as k_tie, coalesce(p.key_seq, 0) as k_seq, ${rank} as own_rank) k`;
  }

  /** The user dragged a lead in the leads table: puts it right above or below another one, for this user only. */
  async place(user: User, id: string, next: { id: string; side: 'above' | 'below' }) {
    const lead = await this.getForUser(user, id), other = await this.getForUser(user, next.id);
    if (id === next.id || lead.project_id !== other.project_id) throw badRequest('Move the lead next to another lead of the same project');
    const up = next.side === 'above', sql = this.sql;
    // between the other row and whatever already sits on that side of it
    await sql`
      with o as (select k.* from leads ${this.placesOf(user.id)} where leads.id = ${next.id}),
        me as (select own_rank, email_pinned from leads ${this.placesOf(user.id)} where leads.id = ${id}),
        taken as (select key_seq as seq from lead_places, o where user_id = ${user.id} and lead_id <> ${id} and key_tie = o.k_tie union select 0),
        edge as (select ${up ? sql`min(seq)` : sql`max(seq)`} as seq from taken, o where ${up ? sql`seq > o.k_seq` : sql`seq < o.k_seq`})
      insert into lead_places (user_id, lead_id, key_rank, key_returned, key_pinned, key_at, key_tie, key_seq, was_rank, was_pinned)
      select ${user.id}, ${id}, o.k_rank, o.k_returned, o.k_pinned, o.k_at, o.k_tie,
        coalesce((o.k_seq + edge.seq) * 0.5, o.k_seq + ${up ? 1 : -1}::int), me.own_rank, me.email_pinned from o, me, edge
      on conflict (user_id, lead_id) do update set key_rank = excluded.key_rank, key_returned = excluded.key_returned, key_pinned = excluded.key_pinned,
        key_at = excluded.key_at, key_tie = excluded.key_tie, key_seq = excluded.key_seq, was_rank = excluded.was_rank, was_pinned = excluded.was_pinned, placed_at = now()`;
  }

  /** Back to the automatic order in this project, for this user. */
  async clearPlaces(user: User, projectId: string) {
    if (!(await this.core.canAccessProject(user, projectId))) throw notFound('Project not found');
    await this.sql`delete from lead_places where user_id = ${user.id} and lead_id in (select id from leads where project_id = ${projectId})`;
  }

  async timeline(leadId: string): Promise<LeadEvent[]> {
    return this.sql<LeadEvent[]>`select * from lead_events where lead_id = ${leadId} order by created_at, id`;
  }

  async addEvent(leadId: string, kind: string, body: Record<string, unknown> = {}, userId: string | null = null, sql: Sql = this.sql) {
    const [e] = await sql<LeadEvent[]>`
      insert into lead_events (lead_id, kind, body, user_id)
      values (${leadId}, ${kind}, ${sql.json(body as any)}, ${userId}) returning *`;
    await sql`update leads set last_activity_at = now() where id = ${leadId}`;
    return e;
  }

  /** Finds an existing lead in the project with the same email or phone. */
  async findMatch(projectId: string, email: string | null, phone: string | null): Promise<Lead | null> {
    if (!email && !phone) return null;
    const [l] = await this.sql<Lead[]>`
      select * from leads where project_id = ${projectId}
        and (${email}::text is not null and email = ${email} or ${phone}::text is not null and phone = ${phone})
      order by created_at desc limit 1`;
    return l ?? null;
  }

  /** Every lead in the project with the same email or phone, newest first. */
  async findMatches(projectId: string, email: string | null, phone: string | null, sql: Sql = this.sql): Promise<Lead[]> {
    if (!email && !phone) return [];
    return sql<Lead[]>`
      select * from leads where project_id = ${projectId}
        and (${email}::text is not null and email = ${email} or ${phone}::text is not null and phone = ${phone})
      order by created_at desc limit 50`;
  }

  /** The newest lead for each of these phones (10 digits), for naming callers. */
  async byPhones(projectId: string, phones: string[]): Promise<Map<string, Lead>> {
    if (!phones.length) return new Map();
    const rows = await this.sql<Lead[]>`select distinct on (phone) * from leads
      where project_id = ${projectId} and phone in ${this.sql(phones)} order by phone, created_at desc`;
    return new Map(rows.map((l) => [l.phone!, l]));
  }

  async findByEmail(projectId: string, emailIn: string): Promise<Lead | null> {
    const email = normalizeEmail(emailIn);
    return email ? this.findMatch(projectId, email, null) : null;
  }

  /**
   * Creates a lead from an inquiry, or updates the existing one: the same email or the same phone is the same lead, whatever the name.
   * A lost lead with a new inquiry goes back to working; a sold lead stays sold.
   */
  async upsertFromInquiry(projectId: string, inquiryId: string | null, c: InquiryContact,
    opts: { channel?: LeadChannel; assignTo?: string; addedBy?: string } = {}): Promise<{ lead: Lead; created: boolean }> {
    const email = normalizeEmail(c.email);
    const phone = normalizePhone(c.phone);
    // details that came in a shape the CRM cannot store (a 7-digit phone, "ann at x dot com") are kept on the timeline
    const asSent = [
      c.phone?.trim() && !phone ? `Phone as sent: ${c.phone.trim()}.` : '',
      c.email?.trim() && !email ? `Email as sent: ${c.email.trim()}.` : '',
    ].filter(Boolean).join(' ');
    const withAsSent = (note: string) => (asSent ? `${note} ${asSent}` : note);
    const first = (c.firstName ?? '').trim(), last = (c.lastName ?? '').trim();
    const norm = (n: string) => n.toLowerCase().replace(/[^\p{L}]/gu, '');
    const done = await this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      // One inquiry at a time per project, so a form sent twice at once cannot make two leads.
      await sql`select pg_advisory_xact_lock(hashtext('lead-intake'), hashtext(${projectId}))`;
      const matches = await this.findMatches(projectId, email, phone, sql);
      // More than one (duplicates from before): the one with the same first name, or else the newest.
      const existing = matches.find((l) => norm(l.first_name) && norm(l.first_name) === norm(first)) ?? matches[0];
      if (existing) {
        const reopen = existing.status === 'lost';
        const [lead] = await sql<Lead[]>`
          update leads set
            email = coalesce(email, ${email}), phone = coalesce(phone, ${phone}),
            first_name = case when first_name = '' then ${first} else first_name end,
            last_name = case when last_name = '' then ${last} else last_name end,
            vehicle_interest = case when ${c.vehicleInterest ?? ''} <> '' then ${c.vehicleInterest ?? ''} else vehicle_interest end,
            postal_code = case when ${c.postalCode ?? ''} <> '' then ${(c.postalCode ?? '').slice(0, 20)} else postal_code end,
            status = ${reopen ? 'working' : existing.status},
            returned_at = now(),
            last_activity_at = now()
          where id = ${existing.id} returning *`;
        // The lead keeps its own details; anything different in this inquiry is kept on the timeline.
        const different = [
          first && existing.first_name && norm(first) !== norm(existing.first_name) ? `Name given this time: ${[first, last].filter(Boolean).join(' ')}.` : '',
          email && existing.email && email !== existing.email ? `Email given this time: ${email}.` : '',
          phone && existing.phone && phone !== existing.phone ? `Phone given this time: ${formatPhone(phone)}.` : '',
        ];
        const note = [reopen
          ? 'New inquiry on a lost lead. Reopened as Working.'
          : existing.status === 'sold'
            ? 'New inquiry from a sold customer. Status stays Sold.'
            : 'Repeat inquiry.', ...different].filter(Boolean).join(' ');
        await this.addEvent(lead.id, 'inquiry', { inquiryId, source: c.source ?? '', message: c.message ?? '',
          vehicleInterest: c.vehicleInterest ?? '', note: withAsSent(note), channel: opts.channel ?? 'request' }, opts.addedBy ?? null, sql);
        return { lead, created: false, reopen };
      }
      // Leads belong to the project: everyone in it works them. Only a lead added by hand is marked with who added it.
      const [lead] = await sql<Lead[]>`
        insert into leads (project_id, first_name, last_name, email, phone, source, vehicle_interest, postal_code, channel, assigned_to)
        values (${projectId}, ${first}, ${last}, ${email}, ${phone},
                ${c.source ?? ''}, ${c.vehicleInterest ?? ''}, ${(c.postalCode ?? '').slice(0, 20)}, ${opts.channel ?? 'request'}, ${opts.assignTo ?? null})
        returning *`;
      await this.addEvent(lead.id, 'inquiry', { inquiryId, source: c.source ?? '', message: c.message ?? '',
        vehicleInterest: c.vehicleInterest ?? '', note: withAsSent(opts.addedBy ? 'Added by hand.' : 'New lead.'),
        channel: opts.channel ?? 'request' }, opts.addedBy ?? null, sql);
      return { lead, created: true, reopen: false };
    });
    const { lead, created, reopen } = done;
    if (reopen) await this.events.emit('lead.status_changed', { leadId: lead.id, projectId, from: 'lost', to: 'working' });
    await this.events.emit(created ? 'lead.created' : 'lead.repeat', { leadId: lead.id, projectId, inquiryId });
    return { lead, created };
  }

  /** Adds a lead by hand. Assigned to the person adding it; an existing lead with the same email or phone gets the new inquiry instead. */
  async createManual(by: User, projectId: string, m: ManualLead) {
    if (!(await this.core.canAccessProject(by, projectId))) throw notFound('Project not found');
    if (!normalizeEmail(m.email ?? null) && !normalizePhone(m.phone ?? null)) throw badRequest('Add an email or a phone number');
    return this.upsertFromInquiry(projectId, null, {
      firstName: (m.first_name ?? '').trim(), lastName: (m.last_name ?? '').trim(), email: m.email, phone: m.phone,
      source: m.channel === 'call' ? 'Phone call' : 'Email', vehicleInterest: (m.vehicle_interest ?? '').trim(),
      message: (m.message ?? '').trim(), postalCode: (m.postal_code ?? '').trim(),
    }, { channel: m.channel, assignTo: by.id, addedBy: by.id });
  }

  /** Deletes a lead for good, with its timeline, emails and drafts (admins only). */
  async remove(by: User, id: string) {
    if (by.role !== 'admin') throw forbidden('Only admins can delete leads');
    const lead = await this.getForUser(by, id);
    await this.sql`delete from leads where id = ${id}`;
    await this.core.audit(by.id, 'lead.delete', id, { name: [lead.first_name, lead.last_name].filter(Boolean).join(' '), email: lead.email, phone: lead.phone });
    await this.events.emit('lead.deleted', { leadId: id, projectId: lead.project_id });
  }

  async update(by: User, id: string, patch: Partial<Pick<Lead, 'first_name' | 'last_name' | 'email' | 'phone' |
    'status' | 'assigned_to' | 'vehicle_interest' | 'is_spam' | 'pickup_date' | 'delivery_date' | 'postal_code' |
    'comment' | 'day1_note' | 'day2_note' | 'day3_note' | 'day4_note' | 'day5_note' | 'message_edit'>> & { answered_phone?: boolean; email_sent?: boolean; returning?: boolean;
    /** Why the lead is lost: required when it becomes lost, kept as a comment on the lead. */ lost_reason?: string }): Promise<Lead> {
    const lead = await this.getForUser(by, id);
    const email = patch.email === undefined ? undefined : patch.email === null || patch.email === '' ? null : normalizeEmail(patch.email);
    if (patch.email && !email) throw badRequest('Invalid email');
    const phone = patch.phone === undefined ? undefined : patch.phone === null || patch.phone === '' ? null : normalizePhone(patch.phone);
    if (patch.phone && !phone) throw badRequest('Phone must be a 10 digit US number');
    // A changed email or phone may not turn this lead into a duplicate of another one.
    const newEmail = email && email !== lead.email ? email : null, newPhone = phone && phone !== lead.phone ? phone : null;
    const other = (await this.findMatches(lead.project_id, newEmail, newPhone)).find((l) => l.id !== id);
    if (other) {
      const name = [other.first_name, other.last_name].filter(Boolean).join(' ');
      throw badRequest(`Another lead${name ? `, ${name},` : ''} already has this ${newEmail && other.email === newEmail ? 'email' : 'phone number'}`);
    }
    if (patch.status && !LEAD_STATUSES.includes(patch.status)) throw badRequest('Invalid status');
    const losing = patch.status === 'lost' && lead.status !== 'lost';
    const lostReason = patch.lost_reason?.trim();
    if (losing && !lostReason) throw badRequest("Write a short comment on why it's lost");
    if (patch.assigned_to) {
      const members = await this.core.members(lead.project_id);
      if (!members.some((m) => m.id === patch.assigned_to)) throw badRequest('That user is not in this project');
      if (members.some((m) => m.id === patch.assigned_to && m.ai)) throw badRequest('Leads can only be assigned to people');
    }
    // A day note's date is when it was last changed; an emptied note has none.
    const noteAt = (next: string | undefined, prev: string, prevAt: Date | null) =>
      next === undefined || next === prev ? prevAt : next === '' ? null : new Date();
    const s = this.sql;
    const [updated] = await s<Lead[]>`
      update leads set
        first_name = ${patch.first_name ?? lead.first_name},
        last_name = ${patch.last_name ?? lead.last_name},
        email = ${email === undefined ? lead.email : email},
        phone = ${phone === undefined ? lead.phone : phone},
        status = ${patch.status ?? lead.status},
        assigned_to = ${patch.assigned_to === undefined ? lead.assigned_to : patch.assigned_to},
        vehicle_interest = ${patch.vehicle_interest ?? lead.vehicle_interest},
        is_spam = ${patch.is_spam ?? lead.is_spam},
        postal_code = ${patch.postal_code ?? lead.postal_code},
        comment = ${patch.comment ?? lead.comment},
        day1_note = ${patch.day1_note ?? lead.day1_note},
        day2_note = ${patch.day2_note ?? lead.day2_note},
        day3_note = ${patch.day3_note ?? lead.day3_note},
        day4_note = ${patch.day4_note ?? lead.day4_note},
        day5_note = ${patch.day5_note ?? lead.day5_note},
        day1_note_at = ${noteAt(patch.day1_note, lead.day1_note, lead.day1_note_at)},
        day2_note_at = ${noteAt(patch.day2_note, lead.day2_note, lead.day2_note_at)},
        day3_note_at = ${noteAt(patch.day3_note, lead.day3_note, lead.day3_note_at)},
        day4_note_at = ${noteAt(patch.day4_note, lead.day4_note, lead.day4_note_at)},
        day5_note_at = ${noteAt(patch.day5_note, lead.day5_note, lead.day5_note_at)},
        message_edit = ${patch.message_edit === undefined ? lead.message_edit : patch.message_edit},
        returned_at = ${patch.returning === false ? null : lead.returned_at},
        email_sent_at = ${patch.email_sent === undefined ? lead.email_sent_at : patch.email_sent ? (lead.email_sent_at ?? new Date()) : null},
        pickup_date = ${patch.pickup_date === undefined ? lead.pickup_date : patch.pickup_date || null},
        delivery_date = ${patch.delivery_date === undefined ? lead.delivery_date : patch.delivery_date || null},
        answered_phone_at = ${patch.answered_phone === undefined ? lead.answered_phone_at : patch.answered_phone ? (lead.answered_phone_at ?? new Date()) : null},
        last_activity_at = now()
      where id = ${id} returning *`;
    if (patch.status && patch.status !== lead.status) {
      await this.addEvent(id, 'status', { from: lead.status, to: patch.status }, by.id);
      await this.events.emit('lead.status_changed', { leadId: id, projectId: lead.project_id, from: lead.status, to: patch.status });
    }
    if (losing) await this.addEvent(id, 'note', { text: `Why it's lost: ${lostReason}` }, by.id);
    if (patch.assigned_to !== undefined && patch.assigned_to !== lead.assigned_to) {
      await this.addEvent(id, 'assigned', { userId: patch.assigned_to, by: 'manual' }, by.id);
      if (patch.assigned_to) await this.events.emit('lead.assigned', { leadId: id, projectId: lead.project_id, userId: patch.assigned_to });
    }
    if (patch.answered_phone !== undefined && patch.answered_phone !== !!lead.answered_phone_at) {
      await this.addEvent(id, 'phone_answered', { answered: patch.answered_phone }, by.id);
    }
    for (const k of ['pickup_date', 'delivery_date'] as const) {
      const next = patch[k] === undefined ? undefined : patch[k] || null;
      if (next !== undefined && next !== lead[k]) await this.addEvent(id, k, { date: next }, by.id);
    }
    if (patch.is_spam !== undefined && patch.is_spam !== lead.is_spam) {
      await this.addEvent(id, 'spam', { isSpam: patch.is_spam }, by.id);
      await this.events.emit('lead.spam_changed', { leadId: id, projectId: lead.project_id, isSpam: patch.is_spam });
    }
    // The list's Comment cell is the lead's newest comment: typing there adds a comment to the lead's timeline.
    const comment = patch.comment?.trim();
    if (comment) {
      const [last] = await this.sql<{ text: string }[]>`
        select body->>'text' as text from lead_events where lead_id = ${id} and kind = 'note' order by created_at desc, id desc limit 1`;
      if (last?.text !== comment) await this.addEvent(id, 'note', { text: comment }, by.id);
    }
    return updated;
  }

  /** The customer opened one of our emails (open tracking). Only the first open is kept on the lead. */
  async markOpened(leadId: string, emailId: string) {
    const [l] = await this.sql<{ first: boolean }[]>`update leads set email_opened_at = coalesce(email_opened_at, now())
      where id = ${leadId} returning (email_opened_at = now()) as first`;
    if (l) await this.addEvent(leadId, 'email_opened', { emailId });
  }

  /** Lead numbers for each project this person can see, for leads received in the period (the shared date filter). */
  async metrics(user: User, period: Period | number) {
    const ids = await this.core.projectIdsFor(user);
    const since = await periodSince(this.sql, period);
    return this.sql<{ project_id: string; received: number; reached: number; answered_phone: number; potential: number; deal: number; sold: number; lost: number }[]>`
      select project_id,
        count(*)::int as received,
        count(email_opened_at)::int as reached,
        count(answered_phone_at)::int as answered_phone,
        count(*) filter (where status = 'potential')::int as potential,
        count(*) filter (where status = 'deal')::int as deal,
        count(*) filter (where status = 'sold')::int as sold,
        count(*) filter (where status = 'lost')::int as lost
      from leads where not is_spam and project_id = any(${ids}::uuid[]) and created_at >= ${since}
      group by project_id`;
  }

  /**
   * What happened to deals in the period, for each project this person can see, whenever the lead came in.
   * Sold and lost count leads that are in that stage now, on the day they got there. The row with project_id null is all projects together.
   * By user, a lead counts for its salesperson, or without one for whoever moved it to its stage.
   */
  async dealMetrics(user: User, period: Period | number, by: MetricsBy = 'project') {
    const ids = await this.core.projectIdsFor(user);
    const since = await periodSince(this.sql, period);
    return this.sql<DealMetrics[]>`
      with l as (
        select ${by === 'user' ? this.sql`coalesce(assigned_to, (select e.user_id from lead_events e where e.lead_id = leads.id and e.kind = 'status'
            and e.body->>'to' = leads.status order by e.created_at desc, e.id desc limit 1))` : this.sql`project_id`} as key, status, created_at,
          coalesce((select max(e.created_at) from lead_events e where e.lead_id = leads.id and e.kind = 'status' and e.body->>'to' = leads.status), created_at) as stage_at,
          (select max(e.created_at) from lead_events e where e.lead_id = leads.id and e.kind = 'status' and e.body->>'to' in ('deal', 'appointment')) as deal_at
        from leads where not is_spam and project_id = any(${ids}::uuid[])
      )
      select key as ${this.sql(`${by}_id`)},
        count(*) filter (where status = 'sold' and stage_at >= ${since})::int as sold,
        count(*) filter (where status = 'deal')::int as active_deals,
        count(*) filter (where deal_at >= ${since})::int as new_deals,
        count(*) filter (where status = 'lost' and stage_at >= ${since})::int as lost,
        count(*) filter (where status = 'lost' and stage_at >= ${since} and deal_at is not null)::int as lost_deals,
        percentile_cont(0.5) within group (order by extract(epoch from stage_at - created_at)::float8)
          filter (where status = 'sold' and stage_at >= ${since}) as seconds_to_sell
      from l group by ${by === 'user' ? this.sql`key` : this.sql`grouping sets ((key), ())`}`;
  }

  /** "Needs attention" across the projects this person can see: every project in the workspace for admins, their own for users. */
  async attention(user: User) {
    const sql = this.sql;
    const ids = await this.core.projectIdsFor(user);
    const visible = sql`not leads.is_spam and leads.project_id = any(${ids}::uuid[])`;
    const [{ today, tomorrow }] = await sql<{ today: string; tomorrow: string }[]>`
      select to_char((now() at time zone ${BUSINESS_TZ})::date, 'YYYY-MM-DD') as today,
             to_char((now() at time zone ${BUSINESS_TZ})::date + 1, 'YYYY-MM-DD') as tomorrow`;
    const cols = sql`id, project_id, first_name, last_name, phone, email, vehicle_interest, status, assigned_to,
      to_char(pickup_date, 'YYYY-MM-DD') as pickup_date, to_char(delivery_date, 'YYYY-MM-DD') as delivery_date, last_activity_at`;
    const pickups = await sql`select ${cols} from leads where ${visible} and pickup_date between ${today}::date and ${tomorrow}::date order by pickup_date, last_name`;
    const deliveries = await sql`select ${cols} from leads where ${visible} and delivery_date between ${today}::date and ${tomorrow}::date order by delivery_date, last_name`;
    const upcoming = await sql`select ${cols} from leads where ${visible} and status = 'sold' and pickup_date > ${tomorrow}::date order by pickup_date limit 100`;
    const soldNoDate = await sql`select ${cols} from leads where ${visible} and status = 'sold' and pickup_date is null order by last_activity_at desc limit 100`;
    const deals = await sql`select ${cols},
        (select json_build_object('kind', e.kind, 'body', e.body, 'at', e.created_at) from lead_events e
          where e.lead_id = leads.id order by e.created_at desc, e.id desc limit 1) as last_event
      from leads where ${visible} and status = 'deal' order by last_activity_at desc limit 200`;
    // open to-dos due today or earlier
    const todosDue = await sql`select t.id as todo_id, t.text as todo_text, to_char(t.due_date, 'YYYY-MM-DD') as due_date, leads.id,
        leads.project_id, leads.first_name, leads.last_name, leads.phone, leads.email, leads.vehicle_interest, leads.status,
        leads.assigned_to, leads.last_activity_at
      from lead_todos t join leads on leads.id = t.lead_id
      where t.done_at is null and t.due_date <= ${today}::date and ${visible}
      order by t.due_date, leads.last_name limit 200`;
    return { today, tomorrow, pickups, deliveries, upcoming, soldNoDate, deals, todosDue };
  }

  // ---- to-dos ----
  private get todoCols() { return this.sql`id, lead_id, text, to_char(due_date, 'YYYY-MM-DD') as due_date, done_at, done_by, created_by, created_at`; }

  /** Open ones first (soonest due first), then done ones (latest first). */
  async todos(leadId: string): Promise<LeadTodo[]> {
    return this.sql<LeadTodo[]>`select ${this.todoCols} from lead_todos where lead_id = ${leadId}
      order by done_at is not null, case when done_at is null then due_date end nulls last, done_at desc, created_at`;
  }

  async addTodo(by: User, leadId: string, t: { text: string; due_date?: string | null }) {
    await this.getForUser(by, leadId);
    const text = t.text.trim();
    if (!text) throw badRequest('To-do is empty');
    const [todo] = await this.sql<LeadTodo[]>`insert into lead_todos (lead_id, text, due_date, created_by)
      values (${leadId}, ${text}, ${t.due_date || null}, ${by.id}) returning ${this.todoCols}`;
    await this.addEvent(leadId, 'todo_added', { todoId: todo.id, text, due: todo.due_date }, by.id);
    return todo;
  }

  async updateTodo(by: User, todoId: string, p: { text?: string; due_date?: string | null; done?: boolean }) {
    const [cur] = await this.sql<LeadTodo[]>`select ${this.todoCols} from lead_todos where id = ${todoId}`;
    if (!cur) throw notFound('To-do not found');
    await this.getForUser(by, cur.lead_id);
    const text = p.text !== undefined ? p.text.trim() : cur.text;
    if (!text) throw badRequest('To-do is empty');
    const due = p.due_date !== undefined ? p.due_date || null : cur.due_date;
    const doneChanged = p.done !== undefined && p.done !== !!cur.done_at;
    const [todo] = await this.sql<LeadTodo[]>`update lead_todos set text = ${text}, due_date = ${due},
        done_at = ${doneChanged ? (p.done ? this.sql`now()` : null) : this.sql`done_at`},
        done_by = ${doneChanged ? (p.done ? by.id : null) : this.sql`done_by`}
      where id = ${todoId} returning ${this.todoCols}`;
    if (doneChanged) await this.addEvent(cur.lead_id, p.done ? 'todo_done' : 'todo_reopened', { todoId, text }, by.id);
    return todo;
  }

  async deleteTodo(by: User, todoId: string) {
    const [cur] = await this.sql<LeadTodo[]>`select ${this.todoCols} from lead_todos where id = ${todoId}`;
    if (!cur) throw notFound('To-do not found');
    await this.getForUser(by, cur.lead_id);
    await this.sql`delete from lead_todos where id = ${todoId}`;
  }

  async addNote(by: User, id: string, text: string) {
    await this.getForUser(by, id);
    if (!text.trim()) throw badRequest('Note is empty');
    return this.addEvent(id, 'note', { text: text.trim() }, by.id);
  }

  /** Changes a comment's text; the comment keeps its author and time, and is marked as edited. */
  /** The user's leads-table column widths for one project ({} until they drag one). */
  async columnWidths(user: User, projectId: string): Promise<Record<string, number>> {
    if (!(await this.core.canAccessProject(user, projectId))) throw notFound('Project not found');
    const [row] = await this.sql<{ widths: Record<string, number> }[]>`
      select widths from lead_column_widths where user_id = ${user.id} and project_id = ${projectId}`;
    return row?.widths ?? {};
  }

  async saveColumnWidths(user: User, projectId: string, widths: Record<string, number>) {
    if (!(await this.core.canAccessProject(user, projectId))) throw notFound('Project not found');
    await this.sql`
      insert into lead_column_widths (user_id, project_id, widths) values (${user.id}, ${projectId}, ${this.sql.json(widths as any)})
      on conflict (user_id, project_id) do update set widths = excluded.widths, updated_at = now()`;
    return widths;
  }

  async editNote(by: User, leadId: string, noteId: number, text: string) {
    await this.getForUser(by, leadId);
    if (!text.trim()) throw badRequest('Comment is empty');
    const [e] = await this.sql<LeadEvent[]>`
      update lead_events set body = body || ${this.sql.json({ text: text.trim(), editedAt: new Date().toISOString(), editedBy: by.id } as any)}
      where id = ${noteId} and lead_id = ${leadId} and kind = 'note' returning *`;
    if (!e) throw notFound('Comment not found');
    return e;
  }

  /** Before a user is deleted: their open leads stay in the project, with nobody's name on them. */
  async reassignOpenLeadsOf(userId: string): Promise<number> {
    const leads = await this.sql<{ id: string }[]>`
      update leads set assigned_to = null where assigned_to = ${userId} and status in ${this.sql(OPEN_STATUSES)} returning id`;
    for (const l of leads) await this.addEvent(l.id, 'assigned', { userId: null, by: 'user_deleted' });
    return leads.length;
  }
}
