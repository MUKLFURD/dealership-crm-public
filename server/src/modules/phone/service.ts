import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Sql } from '../../db.js';
import type { SecretBox } from '../../shared/crypto.js';
import type { CoreService, User } from '../core/service.js';
import type { LeadsService } from '../leads/service.js';
import type { ContactsService } from '../contacts/service.js';
import { badRequest, forbidden, HttpError, notFound } from '../../shared/errors.js';
import { normalizePhone } from '../../shared/phone.js';
import { periodSince, type MetricsBy, type Period } from '../../shared/period.js';
import { areaInfo } from '../../shared/areaCodes.js';
import { identityOf, parsePhone, PhoneAccounts, showPhone, type OpenHours, type PhoneNumber } from './accounts.js';
import { Greetings } from './greetings.js';
import { LiveHub } from './live.js';
import type { Pbx } from './pbx.js';
import { AgentService, type Agent, type AgentDeps } from './agents.js';
import type { Said, VoiceConnect } from './agent-talk.js';
import { AgentTries } from './agent-try.js';
import { isSip, outgoingSid, SipCalls } from './sip-calls.js';
import { plainError, tag, text, twiml, TwilioError, type PhoneFetch } from './twilio.js';

export type CallResult = 'person' | 'voicemail' | 'robot' | 'hangup' | 'no_answer' | 'answered' | 'missed' | 'left_voicemail';
/** What someone can correct a result to. */
export const OUT_RESULTS = ['person', 'voicemail', 'robot', 'hangup', 'no_answer'] as const;
export const IN_RESULTS = ['answered', 'missed', 'left_voicemail', 'robot', 'hangup'] as const;

export interface PhoneMetrics {
  project_id?: string; /** by user; null: nobody */ user_id?: string | null; calls_out: number; /** calls out where a person picked up */ reached: number; calls_in: number; missed: number;
  talk_seconds: number; texts_out: number; texts_in: number;
}
export interface CallRow {
  id: string; thread_id: string; number_id: string | null; number_label: string; direction: 'in' | 'out'; user_id: string | null; claimed_at: Date | null;
  status: 'starting' | 'ringing' | 'active' | 'voicemail' | 'ended'; result: CallResult | null; result_by: string | null; machine: string | null;
  ended_by: 'us' | 'them' | null; note: string; steps: { at: number; t: string }[]; customer_sid: string | null; agent_sid: string | null; conference_sid: string | null;
  started_at: Date; answered_at: Date | null; ended_at: Date | null; seconds: number;
  agent_id: string | null; transcript: Said[]; agent_waits: number[];
  recording_sid: string | null; recording_file: string | null; recording_mime: string | null; recording_seconds: number | null;
  /** joined in */
  project_id: string; phone: string;
}
export interface Thread { id: string; project_id: string; phone: string; muted_until: Date | null; unread: number; call_back: boolean; opted_out: boolean; last_at: Date }
interface TextRow {
  id: string; thread_id: string; number_id: string | null; number_label: string; direction: 'in' | 'out'; user_id: string | null; body: string;
  status: 'sending' | 'sent' | 'delivered' | 'failed' | 'received'; error: string | null; provider_sid: string | null; created_at: Date;
}
export interface PhoneFile { id: string; project_id: string; text_id: string | null; name: string; mime: string; size_bytes: number; stored_name: string | null; remote_url: string | null; created_by: string | null }
export interface Person { name: string; lead_id: string | null; car: string; stage: string; contact: boolean; state: string }

/** Someone who picks up and is gone this fast hung up on us. */
const HANGUP_SECONDS = 5;
/** Machine detection answers within a few seconds for a person. Still nothing by now means a long recorded greeting. */
const PERSON_KNOWN_BY = 12;
/** A person who pressed Answer has this long until their browser is connected; after that others can answer. */
const CLAIM_SECONDS = 20;
const FILE_LIMIT = 5 * 1024 * 1024;

/** What happened with a call. Null while it is not known. */
export function decide(c: { direction: 'in' | 'out'; answered: boolean; seconds: number; machine: string | null; endedBy: 'us' | 'them' | null; voicemail: boolean; detects: boolean }): CallResult {
  if (c.direction === 'in') return c.answered ? 'answered' : c.voicemail ? 'left_voicemail' : 'missed';
  if (!c.answered) return 'no_answer';
  if (['machine_end_beep', 'machine_end_silence', 'machine'].includes(c.machine ?? '')) return 'voicemail';
  if (c.machine === 'machine_start' || c.machine === 'machine_end_other' || c.machine === 'fax') return 'robot';
  if (c.endedBy !== 'us' && c.seconds <= HANGUP_SECONDS) return 'hangup';
  if (c.detects && c.machine === null && c.seconds >= PERSON_KNOWN_BY) return 'voicemail';
  return 'person';
}

/** Is the dealership open right now? No hours set: always. */
export function isOpen(hours: OpenHours[] | null, timeZone: string, now = new Date()): boolean {
  if (!hours) return true;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const day = hours[['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday)];
  const time = `${parts.hour}:${parts.minute}`;
  return !!day?.on && time >= day.from && time < day.to;
}

/** "Until I unmute". */
const FOREVER = new Date('9999-12-31T00:00:00Z');
const isMuted = (t: Pick<Thread, 'muted_until'>) => !!t.muted_until && t.muted_until > new Date();

const names = (list: string[]) => (list.length < 2 ? list[0] ?? '' : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/**
 * Calls and texts. Every Twilio call is a small conference room: the browser is one side, the customer the other.
 * That is what makes hold, a recording notice and moving a ringing caller to whoever answers possible.
 * Calls on SIP accounts work the same way on our own phone system: see sip-calls.ts, which uses what is not private here.
 */
export class PhoneService {
  readonly live = new LiveHub();
  readonly accounts: PhoneAccounts;
  readonly greetings: Greetings;
  readonly sip: SipCalls;
  readonly agents: AgentService;
  readonly tries: AgentTries;
  private running = new Set<Promise<unknown>>();

  constructor(private sql: Sql, box: SecretBox, private core: CoreService, private leads: LeadsService, private contacts: ContactsService,
    o: { fetch: PhoneFetch; publicUrl: string; uploadDir: string; appSecret: string; pbx: Pbx | null; agents: AgentDeps; voiceConnect?: VoiceConnect; audioHost: string; audioPort: number }, private log: (msg: string, err: unknown) => void = () => {}) {
    this.accounts = new PhoneAccounts(sql, box, core, o.fetch, o.publicUrl);
    this.greetings = new Greetings(sql, async (id) => { const p = await core.getProject(id); return p?.dealership || p?.name || 'us'; }, o.uploadDir, o.publicUrl, o.appSecret);
    this.agents = new AgentService(sql, box, core, leads, this.greetings, o.agents, log);
    this.tries = new AgentTries(this.agents, log, o.voiceConnect);
    this.sip = new SipCalls(sql, this, o.pbx, log, { connect: o.voiceConnect, host: o.audioHost, port: o.audioPort });
  }

  /** Work that must not hold up an answer to Twilio, such as fetching a recording. */
  private later(what: string, job: () => Promise<unknown>) {
    const p = job().catch((e) => this.log(what, e)).finally(() => this.running.delete(p));
    this.running.add(p);
  }
  async idle() { await this.sip.idle(); await this.agents.idle(); while (this.running.size) await Promise.all([...this.running]); }

  // ---- people ----
  async ringMe(userId: string): Promise<boolean> {
    const [r] = await this.sql<{ ring_me: boolean }[]>`select ring_me from phone_user_settings where user_id = ${userId}`;
    return r?.ring_me ?? true;
  }
  async setRingMe(userId: string, on: boolean) {
    await this.sql`insert into phone_user_settings (user_id, ring_me) values (${userId}, ${on}) on conflict (user_id) do update set ring_me = excluded.ring_me`;
  }

  private async people(projectId: string, phones: string[]): Promise<Map<string, Person>> {
    const short = new Map(phones.map((p) => [p, normalizePhone(p)]));
    const us = [...new Set([...short.values()].filter((p) => p !== null))];
    const [leads, contacts] = await Promise.all([this.leads.byPhones(projectId, us), this.contacts.byPhones(projectId, us)]);
    return new Map(phones.map((p) => {
      const l = leads.get(short.get(p) ?? ''), c = contacts.get(short.get(p) ?? '');
      const full = (x?: { first_name: string; last_name: string }) => (x ? [x.first_name, x.last_name].filter(Boolean).join(' ') : '');
      return [p, { name: full(l) || full(c) || (p === 'hidden' ? 'Hidden number' : ''), lead_id: l?.id ?? null, car: l?.vehicle_interest ?? '', stage: l?.status ?? '', contact: !!c, state: areaInfo(p)?.stateName ?? '' }];
    }));
  }
  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const id of new Set(ids)) if (id) out.set(id, (await this.core.getUser(id))?.name ?? 'Someone');
    return out;
  }

  // ---- conversations ----
  private async threadFor(projectId: string, phone: string): Promise<Thread> {
    const [t] = await this.sql<Thread[]>`insert into phone_threads (project_id, phone) values (${projectId}, ${phone})
      on conflict (project_id, phone) do update set phone = excluded.phone returning *`;
    return t;
  }
  /** The conversation with a phone number, made when there is none yet (to text someone new). */
  async openThread(user: User, projectId: string, phoneIn: string): Promise<Thread> {
    await this.core.assertProjectAccess(user, projectId);
    const phone = parsePhone(phoneIn);
    if (!phone) throw badRequest('Type the full phone number, such as (512) 555-0100');
    return this.threadFor(projectId, phone);
  }
  async threadForUser(user: User, id: string): Promise<Thread> {
    const [t] = await this.sql<Thread[]>`select * from phone_threads where id = ${id}`;
    if (!t) throw notFound('Conversation not found');
    await this.core.assertProjectAccess(user, t.project_id);
    return t;
  }

  async threads(user: User, projectId: string, f: { view?: 'all' | 'call_back' | 'voicemail' | 'unread' | 'muted'; q?: string; numberId?: string }) {
    await this.core.assertProjectAccess(user, projectId);
    const sql = this.sql, q = f.q?.trim().toLowerCase() ?? '', digits = q.replace(/\D/g, '');
    const rows = await sql<(Thread & { kind: 'call' | 'text'; direction: 'in' | 'out'; result: CallResult | null; status: string; body: string; number_label: string; at: Date })[]>`
      select t.*, l.kind, l.direction, l.result, l.status, l.body, l.number_label, l.at from phone_threads t
      join lateral (
        (select 'call' as kind, direction, result, status, '' as body, number_label, started_at as at from phone_calls where thread_id = t.id order by started_at desc limit 1)
        union all
        (select 'text', direction, null, status, left(body, 200), number_label, created_at from phone_texts where thread_id = t.id order by created_at desc limit 1)
        order by at desc limit 1) l on true
      where t.project_id = ${projectId}
        ${f.view === 'call_back' ? sql`and t.call_back` : sql``}
        ${f.view === 'unread' ? sql`and t.unread > 0` : sql``}
        ${f.view === 'muted' ? sql`and t.muted_until > now()` : sql``}
        ${f.view === 'voicemail' ? sql`and exists (select 1 from phone_calls c where c.thread_id = t.id and c.result = 'left_voicemail')` : sql``}
        ${f.numberId ? sql`and (exists (select 1 from phone_calls c where c.thread_id = t.id and c.number_id = ${f.numberId}) or exists (select 1 from phone_texts x where x.thread_id = t.id and x.number_id = ${f.numberId}))` : sql``}
      order by l.at desc limit ${q ? 5000 : 300}`;
    const who = await this.people(projectId, rows.map((r) => r.phone));
    return rows.map((r) => ({ ...this.threadView(r, who.get(r.phone)!), last: { kind: r.kind, direction: r.direction, result: r.result, status: r.status, body: r.body, number_label: r.number_label, at: r.at } }))
      .filter((r) => !q || r.name.toLowerCase().includes(q) || (digits.length >= 3 && r.phone.includes(digits))).slice(0, 300);
  }
  private threadView(t: Thread, p: Person) {
    const muted = isMuted(t);
    return {
      id: t.id, project_id: t.project_id, phone: t.phone, ...p, name: p.name || showPhone(t.phone), known: !!p.name,
      unread: t.unread, call_back: t.call_back, opted_out: t.opted_out, muted, muted_until: muted && t.muted_until! < FOREVER ? t.muted_until : null,
    };
  }

  /** One person's whole history: calls and texts, oldest first. */
  async conversation(user: User, id: string) {
    const t = await this.threadForUser(user, id);
    const [calls, texts, who] = await Promise.all([
      this.sql<CallRow[]>`select c.*, t.project_id, t.phone from phone_calls c join phone_threads t on t.id = c.thread_id where thread_id = ${id} order by started_at desc limit 300`,
      this.sql<TextRow[]>`select * from phone_texts where thread_id = ${id} order by created_at desc limit 500`,
      this.people(t.project_id, [t.phone]),
    ]);
    const files = texts.length ? await this.sql<PhoneFile[]>`select * from phone_files where text_id in ${this.sql(texts.map((x) => x.id))} order by created_at, id` : [];
    const people = await this.userNames([...calls, ...texts].map((x) => x.user_id));
    return {
      thread: this.threadView(t, who.get(t.phone)!),
      calls: calls.map((c) => this.callView(c, who.get(t.phone)!, people)),
      texts: texts.map(({ provider_sid, ...x }) => ({ ...x, user_name: x.user_id ? people.get(x.user_id) : null, files: files.filter((f) => f.text_id === x.id).map(fileView) })),
    };
  }

  async markRead(user: User, id: string) {
    const t = await this.threadForUser(user, id);
    if (!t.unread) return;
    await this.sql`update phone_threads set unread = 0 where id = ${id}`;
    await this.changed(t);
  }
  /** Muted people go to voicemail without ringing, and their texts make no sound. until null: no longer muted. */
  async mute(user: User, id: string, until: Date | 'forever' | null) {
    const t = await this.threadForUser(user, id);
    await this.sql`update phone_threads set muted_until = ${until === 'forever' ? FOREVER : until} where id = ${id}`;
    await this.changed(t);
  }
  async setCallBack(user: User, id: string, on: boolean) {
    const t = await this.threadForUser(user, id);
    await this.sql`update phone_threads set call_back = ${on} where id = ${id}`;
    await this.changed(t);
  }
  /** For the badge in the menu: people waiting for a call back or with something unread. */
  async waiting(user: User, projectId: string): Promise<number> {
    await this.core.assertProjectAccess(user, projectId);
    const [r] = await this.sql<{ n: number }[]>`select count(*)::int as n from phone_threads
      where project_id = ${projectId} and (call_back or unread > 0) and (muted_until is null or muted_until <= now())`;
    return r.n;
  }

  /** Names and texts only go to people who may still see them: a tab can stay open after someone is turned off. */
  private async stillIn(u: User, projectId: string) {
    return !!(await this.core.getUser(u.id))?.active && this.core.canAccessProject(u, projectId);
  }
  private async changed(t: Pick<Thread, 'id' | 'project_id'>) {
    await this.live.toEach((u) => this.core.canAccessProject(u, t.project_id), 'changed', { projectId: t.project_id, threadId: t.id });
  }

  // ---- calls: shared by both kinds ----
  async call(id: string): Promise<CallRow> {
    const [c] = await this.sql<CallRow[]>`select c.*, t.project_id, t.phone from phone_calls c join phone_threads t on t.id = c.thread_id where c.id = ${id}`;
    if (!c) throw notFound('Call not found');
    return c;
  }
  async callForUser(user: User, id: string): Promise<CallRow> {
    const c = await this.call(id);
    await this.core.assertProjectAccess(user, c.project_id);
    return c;
  }
  /** A call this person is on: only they can hold it, hang it up and so on. */
  private async myCall(user: User, id: string): Promise<CallRow> {
    const c = await this.callForUser(user, id);
    if (c.user_id !== user.id) throw forbidden('This is not your call');
    return c;
  }
  private callView(c: CallRow, p: Person, people: Map<string, string>) {
    return {
      id: c.id, thread_id: c.thread_id, project_id: c.project_id, phone: c.phone, name: p.name || showPhone(c.phone), lead_id: p.lead_id, car: p.car, stage: p.stage,
      number_id: c.number_id, number_label: c.number_label, direction: c.direction, user_id: c.user_id, user_name: c.user_id ? people.get(c.user_id) ?? null : null,
      status: c.status, result: c.result, corrected: !!c.result_by, note: c.note, steps: c.steps, started_at: c.started_at, answered_at: c.answered_at, seconds: c.seconds,
      ai: !!c.agent_id, transcript: c.transcript, waits: c.agent_waits,
      has_recording: !!c.recording_file, recording_seconds: c.recording_seconds, recording_coming: !!c.recording_sid && !c.recording_file,
    };
  }
  async viewCall(id: string) {
    const c = await this.call(id);
    const [who, people] = await Promise.all([this.people(c.project_id, [c.phone]), this.userNames([c.user_id])]);
    return this.callView(c, who.get(c.phone)!, people);
  }
  async step(id: string, t: string) {
    await this.sql`update phone_calls set steps = steps || jsonb_build_array(jsonb_build_object('at', greatest(0, round(extract(epoch from now() - started_at)))::int, 't', ${t}::text)) where id = ${id}`;
  }
  /** Tells the person on the call, and refreshes the conversation for everyone looking at it. */
  async callChanged(id: string) {
    const v = await this.viewCall(id);
    if (v.user_id) this.live.toUsers([v.user_id], 'call', v);
    await this.changed({ id: v.thread_id, project_id: v.project_id });
  }
  private stopRinging(callId: string, projectId: string, by: string | null = null) {
    return this.live.toEach((u) => this.core.canAccessProject(u, projectId), 'ring_stop', { callId, by });
  }

  async startCall(user: User, input: { numberId: string; phone: string }) {
    const n = await this.accounts.usable(user, input.numberId);
    const phone = parsePhone(input.phone);
    if (!phone) throw badRequest('Type the full phone number, such as (512) 555-0100');
    if (phone === n.phone) throw badRequest('This is the number you are calling from');
    const t = await this.threadFor(n.project_id!, phone);
    const id = randomUUID(), connect = await this.connectInfo(user, n, id);
    await this.sql`insert into phone_calls (id, thread_id, number_id, number_label, direction, user_id, customer_sid) values (${id}, ${t.id}, ${n.id}, ${n.label}, 'out', ${user.id}, ${n.kind === 'sip' ? outgoingSid(id) : null})`;
    await this.sql`update phone_threads set last_at = now(), call_back = false where id = ${t.id}`;
    await this.changed(t);
    return { call: await this.viewCall(id), connect };
  }
  /** What the browser needs to join the call. */
  private async connectInfo(user: User, n: PhoneNumber, callId: string) {
    if (n.kind === 'sip') return { kind: 'sip' as const, ...this.sip.invite(callId) };
    return { kind: 'twilio' as const, token: this.accounts.browserPass(await this.accounts.connection(n.connection_id), user.id) };
  }

  /** The first to press Answer gets the call. */
  async answer(user: User, id: string) {
    const c = await this.callForUser(user, id);
    if (!c.number_id) throw notFound('Phone number not found');
    const connect = await this.connectInfo(user, await this.accounts.usable(user, c.number_id), id);
    const [mine] = await this.sql`update phone_calls set user_id = ${user.id}, claimed_at = now() where id = ${id} and direction = 'in' and status = 'ringing'
      and (claimed_at is null or claimed_at < now() - make_interval(secs => ${CLAIM_SECONDS})) returning id`;
    if (!mine) throw new HttpError(409, c.status === 'ringing' ? 'Someone else just answered this call' : 'The caller already hung up');
    await this.stopRinging(id, c.project_id, user.name);
    return { call: await this.viewCall(id), connect };
  }

  /** The red button. */
  async hangup(user: User, id: string) {
    const c = await this.myCall(user, id);
    if (c.status === 'ended') return;
    await this.sql`update phone_calls set ended_by = coalesce(ended_by, 'us') where id = ${id}`;
    if (isSip(c)) await this.sip.end(c);
    else if (c.customer_sid) await this.endLeg(c);
    // nobody was called yet
    else await this.finish(id);
  }
  private async twilioFor(c: Pick<CallRow, 'number_id'>) {
    const n = c.number_id ? await this.accounts.number(c.number_id) : null;
    if (!n || n.kind !== 'twilio') throw badRequest('This call is not on Twilio');
    return this.accounts.client(await this.accounts.connection(n.connection_id));
  }
  /** Ends the customer's side. Twilio then reports the end, which closes the call here. */
  private async endLeg(c: Pick<CallRow, 'id' | 'number_id' | 'customer_sid'>) {
    try { await (await this.twilioFor(c)).request('POST', `/Calls/${c.customer_sid}.json`, { Status: 'completed' }); }
    catch (e) {
      // it had ended already
      if (e instanceof TwilioError && (e.status === 404 || e.code === 21220)) await this.finish(c.id); else throw e;
    }
  }

  async note(user: User, id: string, p: { note?: string; result?: CallResult }) {
    const c = await this.callForUser(user, id);
    if (p.note !== undefined) await this.sql`update phone_calls set note = ${p.note.trim()} where id = ${id}`;
    if (p.result) {
      if (!(c.direction === 'out' ? OUT_RESULTS : IN_RESULTS).some((r) => r === p.result)) throw badRequest('That does not fit this call');
      await this.sql`update phone_calls set result = ${p.result}, result_by = ${user.id} where id = ${id}`;
    }
    await this.callChanged(id);
  }

  /** The call is over, whatever ended it. Runs once. */
  async finish(id: string) {
    const [done] = await this.sql`update phone_calls set status = 'ended', ended_at = now(),
      seconds = case when answered_at is null then 0 else greatest(0, round(extract(epoch from now() - answered_at)))::int end
      where id = ${id} and status <> 'ended' returning id`;
    if (!done) return;
    const c = await this.call(id);
    // nobody of the team took over from the AI agent
    const onlyAi = !!c.agent_id && c.user_id === c.agent_id;
    if (c.agent_id) await this.agents.keepCaller(c).catch((e) => this.log('saving who called the AI agent failed', e));
    if (c.answered_at) await this.step(id, c.ended_by === 'us' ? `${(await this.userNames([c.user_id])).get(c.user_id ?? '') ?? 'We'} hung up` : 'They hung up');
    else if (c.direction === 'out' && c.ended_by === 'us') await this.step(id, 'Hung up before anyone answered');
    // when the phone company said why, that is the last step already
    else if (c.direction === 'out' && [undefined, 'Their phone is ringing'].includes(c.steps.at(-1)?.t)) await this.step(id, 'Nobody answered');
    const result = await this.settle(id);
    if (c.direction === 'in' && (result !== 'answered' || onlyAi)) {
      await this.sql`update phone_threads set call_back = true, unread = unread + 1, last_at = now() where id = ${c.thread_id}`;
      await this.stopRinging(id, c.project_id);
    } else if (result === 'answered') await this.sql`update phone_threads set call_back = false, last_at = now() where id = ${c.thread_id}`;
    const lead = (await this.people(c.project_id, [c.phone])).get(c.phone)?.lead_id;
    if (lead) await this.leads.addEvent(lead, 'call', { callId: id, direction: c.direction, result, seconds: c.answered_at ? (await this.call(id)).seconds : 0 }, c.user_id);
    await this.callChanged(id);
  }
  /** Works out what happened from what is known by now. A result someone corrected stays. */
  private async settle(id: string): Promise<CallResult> {
    const c = await this.call(id);
    if (c.result_by && c.result) return c.result;
    const result = decide({ direction: c.direction, answered: !!c.answered_at, seconds: c.seconds, machine: c.machine, endedBy: c.ended_by,
      voicemail: !c.answered_at && !!c.recording_seconds, detects: !!c.customer_sid && !isSip(c) });
    await this.sql`update phone_calls set result = ${result} where id = ${id}`;
    return result;
  }

  // ---- calls on Twilio: what it asks and tells us ----
  private hook(name: string, q: Record<string, string | number>) { return this.accounts.hook(name, q); }
  private goto(name: string, q: Record<string, string | number>) { return tag('Redirect', { method: 'POST' }, text(this.hook(name, q))); }

  /** A browser joined: put it in the call's room. */
  async browserJoins(callId: string, identity: string, sid: string): Promise<string> {
    const c = await this.call(callId);
    if (!c.user_id || identity !== `client:${identityOf(c.user_id)}` || c.status === 'ended') return twiml(tag('Hangup'));
    await this.sql`update phone_calls set agent_sid = ${sid} where id = ${callId}`;
    return twiml(tag('Dial', {}, tag('Conference', {
      participantLabel: 'crm', beep: false, startConferenceOnEnter: true, endConferenceOnExit: true, waitUrl: '',
      statusCallback: this.hook('voice/room', { call: callId }), statusCallbackEvent: 'start end join leave',
    }, callId)));
  }

  /** Someone joined or left the room. */
  async room(callId: string, p: { event: string; sid: string; conferenceSid: string; endedBySid: string }) {
    const c = await this.call(callId);
    const us = p.sid && p.sid === c.agent_sid;
    if (p.event === 'participant-join' && us) {
      await this.sql`update phone_calls set conference_sid = ${p.conferenceSid} where id = ${callId}`;
      if (c.direction === 'out') await this.dial(callId, p.conferenceSid); else await this.bringIn(callId);
    } else if (p.event === 'participant-leave') {
      await this.sql`update phone_calls set ended_by = coalesce(ended_by, ${us ? 'us' : 'them'}) where id = ${callId} and status in ('ringing', 'active')`;
    } else if (p.event === 'conference-end') {
      if (c.status === 'ended') return;
      if (p.endedBySid) await this.sql`update phone_calls set ended_by = coalesce(ended_by, ${p.endedBySid === c.agent_sid ? 'us' : 'them'}) where id = ${callId}`;
      // our side is gone. Do not leave the customer's phone ringing.
      if (c.customer_sid && (c.direction === 'out' || c.answered_at)) await this.endLeg(c);
      else if (c.direction === 'out') await this.finish(callId);
    }
  }

  /** Our side is on the line: call the customer into the room. Ringing is heard live. */
  private async dial(callId: string, conferenceSid: string) {
    const [go] = await this.sql`update phone_calls set status = 'ringing' where id = ${callId} and status = 'starting' and ended_by is null returning id`;
    if (!go) return;
    const c = await this.call(callId);
    const n = c.number_id ? await this.accounts.number(c.number_id) : null;
    try {
      if (!n) throw notFound('Phone number not found');
      const status = this.hook('voice/customer', { call: callId });
      const leg = await (await this.twilioFor(c)).request('POST', `/Conferences/${conferenceSid}/Participants.json`, {
        From: n.phone, To: c.phone, Label: 'customer', Beep: false, EarlyMedia: true, EndConferenceOnExit: true, Timeout: 45,
        StatusCallback: status, StatusCallbackEvent: ['ringing', 'answered', 'completed'],
        MachineDetection: 'DetectMessageEnd', AmdStatusCallback: this.hook('voice/machine', { call: callId }),
      });
      const [now] = await this.sql<{ ended_by: string | null }[]>`update phone_calls set customer_sid = ${leg.call_sid} where id = ${callId} returning ended_by`;
      // hung up while Twilio was still placing the call
      if (now.ended_by) await this.endLeg({ id: callId, number_id: c.number_id, customer_sid: leg.call_sid });
      else await this.callChanged(callId);
    } catch (e) {
      const why = e instanceof HttpError ? e.message : 'The call could not be placed';
      if (!(e instanceof HttpError)) this.log('placing a call failed', e);
      await this.step(callId, why);
      this.live.toUsers([c.user_id!], 'call_failed', { callId, error: why });
      await this.finish(callId);
      await this.closeRoom(callId);
    }
  }
  /** Our side is on the line: move the waiting caller into the room. */
  private async bringIn(callId: string) {
    const c = await this.call(callId);
    if (c.status !== 'ringing') return this.closeRoom(callId);
    try {
      await (await this.twilioFor(c)).request('POST', `/Calls/${c.customer_sid}.json`, {
        Twiml: twiml(tag('Dial', {}, tag('Conference', { participantLabel: 'customer', beep: false, startConferenceOnEnter: true, endConferenceOnExit: true, waitUrl: '' }, callId))),
      });
      await this.answered(callId);
      await this.record(callId);
      await this.callChanged(callId);
    } catch (e) {
      if (!(e instanceof TwilioError)) throw e;
      // they hung up in that very second
      await this.finish(callId);
      await this.closeRoom(callId);
    }
  }
  /** An AI agent picks up. false: a person was first, or the caller is gone. */
  async agentAnswers(callId: string, a: Agent): Promise<boolean> {
    const [c] = await this.sql`update phone_calls set status = 'active', answered_at = coalesce(answered_at, now()), user_id = ${a.id}, agent_id = ${a.id} where id = ${callId} and status = 'ringing'
      and (claimed_at is null or claimed_at < now() - make_interval(secs => ${CLAIM_SECONDS})) returning id`;
    if (!c) return false;
    await this.step(callId, `${a.name} (AI) answered`);
    await this.stopRinging(callId, (await this.call(callId)).project_id, a.name);
    await this.callChanged(callId);
    return true;
  }
  /** The AI agent leaves a caller who is still there. The call rings again, for people. */
  async agentLeaves(callId: string, why: string): Promise<boolean> {
    const [c] = await this.sql`update phone_calls set status = 'ringing', claimed_at = null where id = ${callId} and status = 'active' and user_id = agent_id returning id`;
    if (c) await this.step(callId, why);
    return !!c;
  }
  /** The caller and one of us are talking. */
  async answered(callId: string) {
    const [c] = await this.sql<{ user_id: string | null }[]>`update phone_calls set status = 'active', answered_at = coalesce(answered_at, now()) where id = ${callId} and status = 'ringing' returning user_id`;
    if (c) await this.step(callId, `${(await this.userNames([c.user_id])).get(c.user_id ?? '') ?? 'Someone'} answered`);
  }
  private async closeRoom(callId: string) {
    const c = await this.call(callId);
    if (c.conference_sid) await (await this.twilioFor(c)).request('POST', `/Conferences/${c.conference_sid}.json`, { Status: 'completed' }).catch(() => {});
  }
  private async record(callId: string) {
    const c = await this.call(callId);
    const n = c.number_id ? await this.accounts.number(c.number_id) : null;
    if (!n?.record || !c.customer_sid) return;
    try {
      // two channels: the customer on one side, us on the other
      await (await this.twilioFor(c)).request('POST', `/Calls/${c.customer_sid}/Recordings.json`, {
        RecordingChannels: 'dual', RecordingStatusCallback: this.hook('voice/recording', { call: callId }), RecordingStatusCallbackEvent: 'completed',
      });
    } catch (e) { this.log('recording could not start', e); await this.step(callId, 'Recording could not start'); }
  }

  /** News about the customer's phone on an outgoing call. */
  async customerPhone(callId: string, status: string, sid: string) {
    await this.customerSid(callId, sid);
    if (status === 'ringing') { await this.step(callId, 'Their phone is ringing'); await this.callChanged(callId); return; }
    if (status === 'in-progress') {
      const [up] = await this.sql`update phone_calls set status = 'active', answered_at = now() where id = ${callId} and status in ('starting', 'ringing') returning id`;
      if (!up) return;
      await this.step(callId, 'Picked up');
      await this.record(callId);
      await this.playNotice(callId);
      await this.callChanged(callId);
      return;
    }
    if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status)) {
      if (status === 'busy') await this.step(callId, 'The line was busy');
      if (status === 'failed') await this.step(callId, 'The phone company could not connect the call');
      await this.finish(callId);
      // nobody joined, so the room would stay open with only us in it
      await this.closeRoom(callId);
    }
  }
  /** "This call is recorded", played to the customer only. Callers hear it before it rings. */
  private async playNotice(callId: string) {
    const c = await this.call(callId);
    const n = c.number_id ? await this.accounts.number(c.number_id) : null;
    if (!n?.record || !n.notice || !c.conference_sid || !(await this.greetings.say(c.project_id, 'notice'))) return;
    try {
      await (await this.twilioFor(c)).request('POST', `/Conferences/${c.conference_sid}/Participants/${c.customer_sid}.json`, { AnnounceUrl: this.hook('voice/notice', { call: callId }), AnnounceMethod: 'POST' });
      await this.step(callId, 'Recording notice played');
    } catch (e) { this.log('recording notice failed', e); await this.step(callId, 'The recording notice could not play'); }
  }
  /** Twilio can report on the customer's phone before it has answered our request to call it. */
  private async customerSid(callId: string, sid: string) {
    if (sid) await this.sql`update phone_calls set customer_sid = ${sid} where id = ${callId} and customer_sid is null`;
  }
  async machine(callId: string, answeredBy: string, sid = '') {
    await this.customerSid(callId, sid);
    await this.sql`update phone_calls set machine = ${answeredBy} where id = ${callId}`;
    const said: Record<string, string> = { human: 'A person answered', machine_end_beep: 'Voicemail greeting, then a beep', machine_end_silence: 'Voicemail greeting', machine_end_other: 'A recorded voice answered', machine_start: 'A recorded voice answered', machine: 'A recorded voice answered', fax: 'A fax machine answered' };
    if (said[answeredBy]) await this.step(callId, said[answeredBy]);
    if ((await this.call(callId)).status === 'ended') await this.settle(callId);
    await this.callChanged(callId);
  }

  /** Someone calls one of our numbers. */
  async incoming(p: { accountSid: string; to: string; from: string; sid: string }): Promise<string> {
    const n = await this.accounts.numberAt(p.accountSid, p.to);
    if (!n?.project_id) return twiml(tag('Reject'));
    const c = await this.logIncoming(n, p.from, p.sid);
    const straight = await this.straightToVoicemail(c, n);
    if (straight) { await this.step(c.id, straight); return twiml(this.goto('voice/voicemail', { call: c.id })); }
    const hello = [await this.greetings.say(n.project_id, 'welcome'), n.record && n.notice ? await this.greetings.say(n.project_id, 'notice') : ''];
    return twiml(...hello.map((x) => x ?? ''), this.goto('voice/ring', { call: c.id, stage: 0 }));
  }
  async logIncoming(n: PhoneNumber, from: string, sid: string): Promise<CallRow> {
    // hidden callers come as a word or as +266696687 ("ANONYMOUS" on a keypad)
    const phone = from === '+266696687' ? 'hidden' : parsePhone(from) ?? 'hidden';
    const t = await this.threadFor(n.project_id!, phone);
    await this.sql`insert into phone_calls (thread_id, number_id, number_label, direction, status, customer_sid) values (${t.id}, ${n.id}, ${n.label}, 'in', 'ringing', ${sid}) on conflict (customer_sid) do nothing`;
    await this.sql`update phone_threads set last_at = now() where id = ${t.id}`;
    const [c] = await this.sql<{ id: string }[]>`select id from phone_calls where customer_sid = ${sid}`;
    return this.call(c.id);
  }
  async muted(c: CallRow): Promise<boolean> {
    const [t] = await this.sql<{ muted: boolean }[]>`select coalesce(muted_until > now(), false) as muted from phone_threads where id = ${c.thread_id}`;
    return t.muted;
  }
  async straightToVoicemail(c: CallRow, n: PhoneNumber): Promise<string | null> {
    if (await this.muted(c)) return 'Muted, so it went straight to voicemail without ringing';
    if (!isOpen(n.hours, n.time_zone)) return 'You were closed, so it went straight to voicemail';
    return null;
  }

  /** Who rings, in turns. */
  private async turns(c: CallRow, n: PhoneNumber): Promise<{ users: string[]; seconds: number }[]> {
    const on: string[] = [];
    for (const id of n.users) {
      const u = await this.core.getUser(id);
      // someone taken off the project can still be on the number
      if (u?.active && (u.general || await this.core.canAccessProject(u, c.project_id)) && await this.ringMe(id)) on.push(id);
    }
    if (!on.length) return [];
    const lead = n.ring_rule === 'owner' ? (await this.leads.byPhones(c.project_id, [normalizePhone(c.phone) ?? ''])).values().next().value : undefined;
    const owner = lead?.assigned_to;
    return owner && on.includes(owner) && on.length > 1 ? [{ users: [owner], seconds: 15 }, { users: on, seconds: n.ring_seconds }] : [{ users: on, seconds: n.ring_seconds }];
  }
  /** Someone pressed Answer and their browser is connecting. */
  beingAnswered(c: CallRow) { return !!c.claimed_at && Date.now() - c.claimed_at.getTime() < CLAIM_SECONDS * 1000; }
  /** Rings the screens of this turn's people. Returns for how many seconds, or null when nobody is left to ring. */
  async ringTurn(c: CallRow, stage: number): Promise<number | null> {
    const n = c.number_id ? await this.accounts.number(c.number_id) : null;
    const turns = n ? await this.turns(c, n) : [], turn = turns[stage];
    if (!turn) {
      if (!turns.length) await this.step(c.id, 'Nobody was available to ring');
      return null;
    }
    await this.step(c.id, `Rang ${names([...(await this.userNames(turn.users)).values()])}`);
    await this.live.toEach(async (u) => turn.users.includes(u.id) && this.stillIn(u, c.project_id), 'ring', await this.viewCall(c.id));
    await this.changed({ id: c.thread_id, project_id: c.project_id });
    return turn.seconds;
  }
  /** The caller hears ringing while the screens of this turn's people ring, then comes back here for the next turn. */
  async ring(callId: string, stage: number): Promise<string> {
    const c = await this.call(callId);
    if (c.status !== 'ringing') return twiml(tag('Hangup'));
    const tone = (times: number) => tag('Play', { loop: times }, text(`${this.hook('ring.wav', {})}`));
    if (this.beingAnswered(c)) return twiml(tone(1), this.goto('voice/ring', { call: callId, stage }));
    const seconds = await this.ringTurn(c, stage);
    if (seconds === null) return twiml(this.goto('voice/voicemail', { call: callId }));
    return twiml(tone(Math.max(1, Math.round(seconds / 6))), this.goto('voice/ring', { call: callId, stage: stage + 1 }));
  }
  /** Calls ringing for this person right now, for a tab that was just opened. */
  async ringingFor(user: User) {
    const rows = await this.sql<{ id: string; number_id: string }[]>`select c.id, c.number_id from phone_calls c join phone_number_users u on u.number_id = c.number_id and u.user_id = ${user.id}
      where c.status = 'ringing' and c.direction = 'in' and c.claimed_at is null and c.started_at > now() - interval '3 minutes'`;
    if (!rows.length || !(await this.ringMe(user.id))) return [];
    const out = [];
    for (const r of rows) {
      const c = await this.call(r.id), n = await this.accounts.number(r.number_id);
      if (await this.core.canAccessProject(user, c.project_id) && n && (await this.turns(c, n)).some((t) => t.users.includes(user.id)) && !(await this.straightToVoicemail(c, n))) out.push(await this.viewCall(r.id));
    }
    return out;
  }

  /** Nobody took the call. false: it is over or someone has it. */
  async toVoicemail(callId: string): Promise<boolean> {
    const c = await this.call(callId);
    const [now] = await this.sql`update phone_calls set status = 'voicemail' where id = ${callId} and status = 'ringing' returning id`;
    if (!now && c.status !== 'voicemail') return false;
    await this.stopRinging(callId, c.project_id);
    await this.changed({ id: c.thread_id, project_id: c.project_id });
    return true;
  }
  async voicemail(callId: string): Promise<string> {
    const hello = await this.toVoicemail(callId) && await this.greetings.say((await this.call(callId)).project_id, 'voicemail');
    if (!hello) return twiml(tag('Hangup'));
    return twiml(hello, tag('Record', { maxLength: 180, timeout: 8, playBeep: true, finishOnKey: '#', action: this.hook('voice/bye', {}), method: 'POST',
      recordingStatusCallback: this.hook('voice/recording', { call: callId }), recordingStatusCallbackEvent: 'completed' }));
  }
  /** "Send to voicemail" while it rings. */
  async sendToVoicemail(user: User, id: string) {
    const c = await this.callForUser(user, id);
    if (!c.number_id) throw notFound('Phone number not found');
    await this.accounts.usable(user, c.number_id);
    if (c.status !== 'ringing' || c.direction !== 'in') return;
    await this.step(id, `${user.name} sent it to voicemail`);
    if (isSip(c)) return this.sip.voicemail(id);
    await (await this.twilioFor(c)).request('POST', `/Calls/${c.customer_sid}.json`, { Url: this.hook('voice/voicemail', { call: id }), Method: 'POST' });
    await this.stopRinging(id, c.project_id);
  }
  /** The caller's phone call is over. */
  async callerGone(sid: string) {
    const [c] = await this.sql<{ id: string; status: string }[]>`select id, status from phone_calls where customer_sid = ${sid}`;
    if (!c) return;
    if (c.status === 'ringing') await this.step(c.id, 'They hung up before voicemail');
    await this.sql`update phone_calls set ended_by = coalesce(ended_by, 'them') where id = ${c.id}`;
    await this.finish(c.id);
  }

  async recordingReady(callId: string, sid: string, seconds: number) {
    if (!/^RE[0-9a-f]{32}$/i.test(sid)) throw badRequest('Not a recording');
    await this.recordingDone(callId, sid, seconds);
  }
  /** sid: what it is called where it was recorded. */
  async recordingDone(callId: string, sid: string, seconds: number) {
    const c = await this.call(callId);
    // a hang-up during the voicemail beep leaves an empty recording
    if (seconds < 1) return;
    await this.sql`update phone_calls set recording_sid = ${sid}, recording_seconds = ${seconds}, recording_file = null where id = ${callId}`;
    if (!c.answered_at) await this.step(callId, `They left a ${seconds} second voicemail`);
    if (c.status === 'ended') await this.settle(callId);
    await this.callChanged(callId);
    this.later('fetching a recording failed', () => this.fetchRecording(callId));
  }
  private async fetchRecording(callId: string) {
    const c = await this.call(callId);
    if (!c.recording_sid || c.recording_file) return;
    await this.sql`update phone_calls set recording_tries = recording_tries + 1 where id = ${callId}`;
    let data: Buffer;
    if (isSip(c)) data = await this.sip.recording(c.recording_sid);
    else { const api = await this.twilioFor(c); ({ data } = await api.download(api.recordingUrl(c.recording_sid))); }
    const file = `call-${callId}.mp3`;
    await mkdir(this.greetings.dir(c.project_id), { recursive: true });
    await writeFile(join(this.greetings.dir(c.project_id), file), data);
    await this.sql`update phone_calls set recording_file = ${file}, recording_mime = 'audio/mpeg' where id = ${callId}`;
    if (isSip(c)) await this.sip.forgetRecording(c.recording_sid);
    await this.callChanged(callId);
  }
  async recording(user: User, id: string): Promise<{ data: Buffer; mime: string }> {
    const c = await this.callForUser(user, id);
    if (!c.recording_file) throw notFound('No recording');
    try { return { data: await readFile(join(this.greetings.dir(c.project_id), c.recording_file)), mime: c.recording_mime! }; }
    catch { throw notFound('The recording is missing'); }
  }

  /** The customer hears the project's hold audio, and neither side hears the other. */
  async hold(user: User, id: string, on: boolean) {
    const c = await this.myCall(user, id);
    if (c.status !== 'active') throw badRequest('The call is not connected yet');
    if (isSip(c)) { await this.sip.hold(c, on); return this.step(id, on ? 'Put on hold' : 'Taken off hold'); }
    const ready = on ? await this.greetings.say(c.project_id, 'hold', 0) : '';
    // no HoldUrl: Twilio's own hold music
    await (await this.twilioFor(c)).request('POST', `/Conferences/${c.conference_sid}/Participants/${c.customer_sid}.json`,
      on ? { Hold: true, ...(ready === null ? {} : { HoldUrl: this.hook('voice/hold', { call: id }), HoldMethod: 'POST' }) } : { Hold: false });
    await this.step(id, on ? 'Put on hold' : 'Taken off hold');
  }
  async holdSound(callId: string): Promise<string> {
    const c = await this.call(callId);
    return twiml((await this.greetings.say(c.project_id, 'hold', 0)) || tag('Pause', { length: 60 }), this.goto('voice/hold', { call: callId }));
  }
  async noticeSound(callId: string): Promise<string> { return twiml((await this.greetings.say((await this.call(callId)).project_id, 'notice')) ?? ''); }

  /** Keypad presses, for "press 1 for sales". Played to the customer's side. */
  async keys(user: User, id: string, digits: string) {
    const c = await this.myCall(user, id);
    if (c.status !== 'active') throw badRequest('The call is not connected yet');
    if (isSip(c)) return this.sip.keys(c, digits);
    await (await this.twilioFor(c)).request('POST', `/Conferences/${c.conference_sid}/Participants/${c.customer_sid}.json`, { AnnounceUrl: this.hook('voice/keys', { d: digits }), AnnounceMethod: 'POST' });
  }

  // ---- texts ----
  async addFile(user: User, projectId: string, name: string, mime: string, data: Buffer) {
    await this.core.assertProjectAccess(user, projectId);
    let out = data, type = mime, fileName = name.slice(0, 200) || 'file';
    if (mime.startsWith('image/') && mime !== 'image/gif') {
      // phones take pictures far bigger than a text can carry
      try { out = await sharp(data, { failOn: 'error' }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer(); }
      catch { throw badRequest(`${name} is not a picture we can read (use JPG, PNG or WebP)`); }
      type = 'image/jpeg'; fileName = `${fileName.replace(/\.[^.]+$/, '')}.jpg`;
    } else if (!['image/gif', 'video/mp4', 'application/pdf'].includes(mime)) throw badRequest(`${name} cannot go in a text. Pictures, MP4 videos and PDF files can.`);
    if (out.length > FILE_LIMIT) throw badRequest(`${name} is too big for a text. The limit is 5 MB.`);
    const stored = randomUUID();
    await mkdir(this.greetings.dir(projectId), { recursive: true });
    await writeFile(join(this.greetings.dir(projectId), stored), out);
    const [f] = await this.sql<PhoneFile[]>`insert into phone_files (project_id, name, mime, size_bytes, stored_name, created_by) values (${projectId}, ${fileName}, ${type}, ${out.length}, ${stored}, ${user.id}) returning *`;
    return fileView(f);
  }
  async file(user: User, id: string): Promise<{ f: PhoneFile; data: Buffer }> {
    const [f] = await this.sql<PhoneFile[]>`select * from phone_files where id = ${id}`;
    if (!f) throw notFound('File not found');
    await this.core.assertProjectAccess(user, f.project_id);
    return { f, data: await this.fileData(f) };
  }
  /** Twilio fetching a file we are sending, through a signed link. */
  async sharedFile(id: string): Promise<{ f: PhoneFile; data: Buffer }> {
    const [f] = await this.sql<PhoneFile[]>`select * from phone_files where id = ${id}`;
    if (!f) throw notFound('File not found');
    return { f, data: await this.fileData(f) };
  }
  private async fileData(f: PhoneFile) {
    if (!f.stored_name) throw notFound('This file is still on its way');
    try { return await readFile(join(this.greetings.dir(f.project_id), f.stored_name)); } catch { throw notFound('The file is missing'); }
  }

  async sendText(user: User, threadId: string, p: { numberId: string; body: string; fileIds: string[] }) {
    const t = await this.threadForUser(user, threadId);
    const n = await this.accounts.usable(user, p.numberId);
    if (n.project_id !== t.project_id) throw badRequest('This number belongs to another project');
    if (n.kind !== 'twilio') throw badRequest(`${n.label} is a SIP number, and texts only work with Twilio numbers`);
    if (t.phone === 'hidden') throw badRequest('Their number is hidden, so they cannot be texted');
    const files = p.fileIds.length ? await this.sql<PhoneFile[]>`select * from phone_files where id in ${this.sql(p.fileIds)} and project_id = ${t.project_id} and text_id is null` : [];
    if (files.length !== new Set(p.fileIds).size) throw badRequest('A file is missing. Attach it again.');
    if (files.reduce((s, f) => s + f.size_bytes, 0) > FILE_LIMIT) throw badRequest('Together the files are too big for a text. The limit is 5 MB.');
    if (!p.body.trim() && !files.length) throw badRequest('Write something first');
    const [x] = await this.sql<TextRow[]>`insert into phone_texts (thread_id, number_id, number_label, direction, user_id, body) values (${t.id}, ${n.id}, ${n.label}, 'out', ${user.id}, ${p.body.trim()}) returning *`;
    if (files.length) await this.sql`update phone_files set text_id = ${x.id} where id in ${this.sql(files.map((f) => f.id))}`;
    let error: string | null = null;
    try {
      const sent = await this.accounts.client(await this.accounts.connection(n.connection_id)).request('POST', '/Messages.json', {
        From: n.phone, To: t.phone, Body: p.body.trim() || undefined, StatusCallback: this.hook('text/status', {}),
        MediaUrl: files.map((f) => this.greetings.link('f', f.id, Date.now() + 24 * 3600_000)),
      });
      // the check for texts sent elsewhere may have seen this one first
      await this.sql`delete from phone_texts where provider_sid = ${sent.sid} and id <> ${x.id}`;
      await this.sql`update phone_texts set provider_sid = ${sent.sid} where id = ${x.id}`;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      error = e.message;
      await this.sql`update phone_texts set status = 'failed', error = ${error} where id = ${x.id}`;
      if (e instanceof TwilioError && e.code === 21610) await this.sql`update phone_threads set opted_out = true where id = ${t.id}`;
    }
    await this.sql`update phone_threads set last_at = now() ${error ? this.sql`` : this.sql`, call_back = false`} where id = ${t.id}`;
    if (!error) await this.leadText(t, 'text_out', p.body.trim(), files.length, user.id);
    await this.changed(t);
    return { error };
  }
  private async leadText(t: Thread, kind: 'text_in' | 'text_out', body: string, files: number, userId: string | null) {
    const lead = (await this.people(t.project_id, [t.phone])).get(t.phone)?.lead_id;
    if (lead) await this.leads.addEvent(lead, kind, { text: body.slice(0, 500), files }, userId);
  }

  async textStatus(sid: string, status: string, code: number | null) {
    const next = status === 'delivered' || status === 'read' ? 'delivered' : status === 'sent' ? 'sent' : status === 'undelivered' || status === 'failed' ? 'failed' : null;
    if (!next) return;
    // news can arrive out of order: delivered is final
    const [x] = await this.sql<{ thread_id: string }[]>`update phone_texts set status = ${next}, error = ${next === 'failed' ? plainError(code, 'Not delivered') : null}
      where provider_sid = ${sid} and status not in ('delivered', 'failed') returning thread_id`;
    if (!x) return;
    const [t] = await this.sql<Thread[]>`select * from phone_threads where id = ${x.thread_id}`;
    await this.changed(t);
  }

  async textIn(p: { accountSid: string; to: string; from: string; sid: string; body: string; media: { url: string; mime: string }[] }) {
    const n = await this.accounts.numberAt(p.accountSid, p.to);
    if (!n?.project_id) return;
    await this.saveText(n, { ...p, direction: 'in', customer: p.from, at: null, quiet: false });
  }
  /** Saves a text once, however often Twilio tells us about it. */
  private async saveText(n: PhoneNumber, p: { sid: string; direction: 'in' | 'out'; customer: string; body: string; media: { url: string; mime: string }[]; at: Date | null; quiet: boolean; status?: 'sent' | 'delivered' | 'failed' }) {
    const phone = parsePhone(p.customer);
    if (!phone) return; // short codes and names, such as a bank's sign-in codes
    const t = await this.threadFor(n.project_id!, phone);
    const [x] = await this.sql<{ id: string }[]>`insert into phone_texts (thread_id, number_id, number_label, direction, body, status, provider_sid, created_at)
      values (${t.id}, ${n.id}, ${n.label}, ${p.direction}, ${p.body}, ${p.direction === 'in' ? 'received' : p.status ?? 'sent'}, ${p.sid}, ${p.at ?? new Date()}) on conflict (provider_sid) do nothing returning id`;
    if (!x) return;
    p.media.forEach((m) => { if (!m.mime) m.mime = 'application/octet-stream'; });
    for (const [i, m] of p.media.entries()) {
      await this.sql`insert into phone_files (project_id, text_id, name, mime, remote_url) values (${t.project_id}, ${x.id}, ${`file-${i + 1}.${extOf(m.mime)}`}, ${m.mime}, ${m.url})`;
    }
    const word = p.body.trim().toUpperCase();
    if (p.direction === 'in' && ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(word)) await this.sql`update phone_threads set opted_out = true where id = ${t.id}`;
    if (p.direction === 'in' && ['START', 'UNSTOP', 'YES'].includes(word)) await this.sql`update phone_threads set opted_out = false where id = ${t.id}`;
    await this.sql`update phone_threads set last_at = greatest(last_at, ${p.at ?? new Date()}), unread = unread + ${p.direction === 'in' && !p.quiet ? 1 : 0} where id = ${t.id}`;
    if (!p.quiet) {
      if (p.direction === 'in') await this.leadText(t, 'text_in', p.body, p.media.length, null);
      const who = (await this.people(t.project_id, [phone])).get(phone)!;
      if (p.direction === 'in' && !isMuted(t)) await this.live.toEach(async (u) => n.users.includes(u.id) && this.stillIn(u, t.project_id), 'text', { threadId: t.id, projectId: t.project_id, name: who.name || showPhone(phone), body: p.body.slice(0, 200), files: p.media.length });
      await this.changed(t);
    }
    if (p.media.length) this.later('fetching a file from a text failed', () => this.fetchFiles(x.id));
  }
  private async fetchFiles(textId: string | null) {
    const rows = await this.sql<(PhoneFile & { connection_id: string; thread_id: string })[]>`select f.*, n.connection_id, x.thread_id from phone_files f join phone_texts x on x.id = f.text_id join phone_numbers n on n.id = x.number_id
      where f.stored_name is null and f.remote_url is not null and f.tries < 6 ${textId ? this.sql`and f.text_id = ${textId}` : this.sql``} order by f.created_at limit 50`;
    for (const f of rows) {
      await this.sql`update phone_files set tries = tries + 1 where id = ${f.id}`;
      try {
        const got = await this.accounts.client(await this.accounts.connection(f.connection_id)).download(f.remote_url!);
        const stored = randomUUID();
        await mkdir(this.greetings.dir(f.project_id), { recursive: true });
        await writeFile(join(this.greetings.dir(f.project_id), stored), got.data);
        await this.sql`update phone_files set stored_name = ${stored}, size_bytes = ${got.data.length} where id = ${f.id}`;
        await this.changed({ id: f.thread_id, project_id: f.project_id });
      } catch (e) { this.log('fetching a file from a text failed', e); }
    }
  }

  // ---- once a minute ----
  async tick() {
    const jobs: [string, () => Promise<unknown>][] = [['checking for texts failed', () => this.checkTexts()], ['closing old calls failed', () => this.closeOld()],
      ['fetching files failed', () => this.fetchFiles(null)], ['fetching recordings failed', () => this.fetchRecordings()]];
    for (const [what, job] of jobs) await job().catch((e) => this.log(what, e));
  }
  private async fetchRecordings() {
    const rows = await this.sql<{ id: string }[]>`select id from phone_calls where recording_sid is not null and recording_file is null and recording_tries < 6 limit 50`;
    for (const r of rows) await this.fetchRecording(r.id).catch((e) => this.log('fetching a recording failed', e));
  }
  /**
   * Asks Twilio for its list of texts, so nothing is missing here: texts sent from another app, texts that came while the
   * CRM was updating, and texts on numbers whose Messaging Service sends incoming ones somewhere else.
   */
  async checkTexts() {
    for (const c of await this.accounts.twilioConnections()) {
      const numbers = new Map((await this.accounts.numbersOf(c.id)).filter((n) => n.project_id).map((n) => [n.phone, n]));
      if (!numbers.size) continue;
      const started = new Date();
      const since = new Date((c.texts_checked_at?.getTime() ?? Date.now() - 24 * 3600_000) - 10 * 60_000);
      try {
        let page: string | null = `/Messages.json?${new URLSearchParams({ PageSize: '200', 'DateSent>': since.toISOString().slice(0, 10) })}`;
        for (let i = 0; page && i < 10; i++) {
          const r: any = await this.accounts.client(c).request('GET', page);
          for (const m of r.messages as any[]) await this.saveListed(c.account_sid!, numbers, m, since);
          page = r.next_page_uri ? `https://api.twilio.com${r.next_page_uri}` : null;
        }
        await this.sql`update phone_connections set texts_checked_at = ${started} where id = ${c.id}`;
      } catch (e) { this.log(`checking texts of ${c.label} failed`, e); }
    }
  }
  private async saveListed(accountSid: string, numbers: Map<string, PhoneNumber>, m: any, since: Date) {
    const inbound = m.direction === 'inbound';
    const n = numbers.get(inbound ? m.to : m.from);
    const at = new Date(m.date_sent ?? m.date_created);
    if (!n || at < since) return;
    const [seen] = await this.sql`select 1 from phone_texts where provider_sid = ${m.sid}`;
    if (seen) return;
    // one of ours that is being sent this very moment
    if (!inbound && (await this.sql`select 1 from phone_texts where number_id = ${n.id} and provider_sid is null and status = 'sending' and created_at > now() - interval '2 minutes'`).length) return;
    const media = Number(m.num_media) > 0
      ? ((await this.accounts.client(await this.accounts.connection(n.connection_id)).request('GET', `/Messages/${m.sid}/Media.json`)).media_list as any[])
        .map((x) => ({ url: `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${m.sid}/Media/${x.sid}`, mime: x.content_type as string })) : [];
    await this.saveText(n, { sid: m.sid, direction: inbound ? 'in' : 'out', customer: inbound ? m.from : m.to, body: m.body ?? '', media, at,
      quiet: Date.now() - at.getTime() > 3600_000, status: m.status === 'delivered' ? 'delivered' : m.status === 'failed' || m.status === 'undelivered' ? 'failed' : 'sent' });
  }
  /** Calls whose ending we never heard of, for example because the CRM was restarting. */
  async closeOld() {
    const rows = await this.sql<CallRow[]>`select c.*, t.project_id, t.phone from phone_calls c join phone_threads t on t.id = c.thread_id
      where c.status <> 'ended' and c.started_at < now() - interval '2 minutes' limit 100`;
    for (const c of rows) {
      // the browser never joined
      if (c.status === 'starting') { await this.finish(c.id); continue; }
      if (isSip(c)) { if (await this.sip.alive(c) === false) await this.finish(c.id); continue; }
      if (!c.customer_sid) { if (!c.number_id || Date.now() - c.started_at.getTime() > 5 * 60_000) await this.finish(c.id); continue; }
      try {
        const now = await (await this.twilioFor(c)).request('GET', `/Calls/${c.customer_sid}.json`);
        if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(now.status)) await this.finish(c.id);
      } catch (e) {
        if (e instanceof HttpError && Date.now() - c.started_at.getTime() > 4 * 3600_000) await this.finish(c.id); else this.log('looking up a call failed', e);
      }
    }
  }

  /**
   * Calls and texts in the period, per project or per user. By user, a call counts for who made or answered it (a missed one for nobody),
   * and a text from a customer for who last texted them.
   */
  async metrics(projectIds: string[], period: Period | number, by: MetricsBy = 'project'): Promise<PhoneMetrics[]> {
    const since = await periodSince(this.sql, period);
    const sql = this.sql;
    const user = by === 'user';
    return sql<PhoneMetrics[]>`
      select key as ${sql(`${by}_id`)}, sum(calls_out)::int as calls_out, sum(reached)::int as reached, sum(calls_in)::int as calls_in, sum(missed)::int as missed,
        sum(talk_seconds)::int as talk_seconds, sum(texts_out)::int as texts_out, sum(texts_in)::int as texts_in
      from (
        select ${user ? sql`c.user_id` : sql`t.project_id`} as key, (c.direction = 'out')::int as calls_out, (c.result = 'person')::int as reached, (c.direction = 'in')::int as calls_in,
          (c.result in ('missed', 'left_voicemail'))::int as missed, case when c.result in ('person', 'answered') then c.seconds else 0 end as talk_seconds,
          0 as texts_out, 0 as texts_in
        from phone_calls c join phone_threads t on t.id = c.thread_id where t.project_id = any(${projectIds}::uuid[]) and c.started_at >= ${since}
        union all
        select ${user ? sql`case when x.direction = 'out' then x.user_id else (select o.user_id from phone_texts o where o.thread_id = x.thread_id
            and o.direction = 'out' and o.user_id is not null and o.created_at <= x.created_at order by o.created_at desc limit 1) end` : sql`t.project_id`}, 0, 0, 0, 0, 0, (x.direction = 'out' and x.status <> 'failed')::int, (x.direction = 'in')::int
        from phone_texts x join phone_threads t on t.id = x.thread_id where t.project_id = any(${projectIds}::uuid[]) and x.created_at >= ${since}
      ) a group by key`;
  }

  /** The project is gone, and so are its recordings and files. */
  async forgetProject(projectId: string) { await rm(this.greetings.dir(projectId), { recursive: true, force: true }); }
}

const fileView = (f: PhoneFile) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size_bytes, ready: !!f.stored_name });
const extOf = (mime: string) => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/amr': 'amr', 'application/pdf': 'pdf', 'text/vcard': 'vcf', 'text/x-vcard': 'vcf' }[mime] ?? 'bin');
