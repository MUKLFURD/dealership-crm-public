import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Sql } from '../../db.js';
import { badRequest, HttpError } from '../../shared/errors.js';
import type { Connection, PhoneNumber } from './accounts.js';
import { holdMusic, type GreetingKind } from './greetings.js';
import { PbxError, type Pbx, type PbxEvent, type PbxListener } from './pbx.js';
import { isOpen, type CallRow, type PhoneService } from './service.js';
import { AgentCalls } from './agent-calls.js';
import type { Agent } from './agents.js';
import type { VoiceConnect } from './agent-talk.js';

/** The name of a connection's account in the phone system, and back. */
const nameOf = (connectionId: string) => `a${connectionId.replace(/-/g, '')}`;
const idOf = (name: string) => name.slice(1).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const enc = encodeURIComponent;
/** customer_sid and agent_sid of a call on SIP: sip: and the channel in the phone system. */
const channelOf = (sid: string | null) => sid!.slice(4);
/** The customer's channel when we call them. */
export const outgoingSid = (callId: string) => `sip:cu-${callId}`;
export const isSip = (c: Pick<CallRow, 'customer_sid'>) => !!c.customer_sid?.startsWith('sip:');
const gone = (e: unknown) => e instanceof PbxError && e.status === 404;
const NEWS = ['StasisStart', 'ChannelDestroyed', 'Dial', 'PlaybackFinished', 'RecordingFinished'];

/** The number the way the provider wants it. */
export function dialed(phone: string, c: Pick<Connection, 'sip_dial_as' | 'sip_prefix'>): string {
  const us = /^\+1(\d{10})$/.exec(phone)?.[1];
  const n = c.sip_dial_as === '+1' ? phone : c.sip_dial_as === '1' ? phone.slice(1) : us ?? `011${phone.slice(1)}`;
  return c.sip_prefix + n;
}

/** What the phone system needs to sign in like MicroSIP does, in the order it has to be made. */
export function accountParts(c: Connection & { password: string }): [type: string, fields: Record<string, string>][] {
  const name = nameOf(c.id), via = c.sip_transport === 'udp' ? '' : `;transport=${c.sip_transport}`;
  // MicroSIP adds ;hide to a proxy it should not mention to the provider, which is what we do anyway
  const proxies = c.sip_proxy.split(',').map((p) => p.trim().replace(/^sips?:/i, '').replace(/;.*$/, '')).filter(Boolean);
  const route: Record<string, string> = proxies.length ? { outbound_proxy: proxies.map((p) => `sip:${p}${via};lr`).join(',') } : {};
  const host = (x: string) => x.replace(/:\d+$/, '');
  return [
    ['auth', { auth_type: 'userpass', username: c.sip_login || c.sip_username, password: c.password }],
    // asking every 25 seconds keeps the way back to us open through the provider's and the server's firewall
    ['aor', { contact: `sip:${proxies[0] ?? c.sip_server}${via}`, qualify_frequency: '25' }],
    ['endpoint', {
      context: 'crm-in', disallow: 'all', allow: 'ulaw,alaw,g722', transport: c.sip_transport, aors: name, outbound_auth: name, from_user: c.sip_username, from_domain: host(c.sip_domain!),
      direct_media: 'no', rtp_symmetric: 'yes', force_rport: 'yes', rewrite_contact: 'yes', trust_id_inbound: 'yes', dtmf_mode: 'auto',
      ...(c.sip_transport === 'tls' ? { media_encryption: 'sdes', media_encryption_optimistic: 'yes' } : {}), ...route,
    }],
    ['identify', { endpoint: name, match: [...new Set([c.sip_server!, ...proxies].map(host))].join(',') }],
    ['registration', {
      server_uri: `sip:${c.sip_server}${via}`, client_uri: `sip:${c.sip_username}@${c.sip_domain}`, contact_user: c.sip_username, outbound_auth: name, transport: c.sip_transport,
      max_random_initial_delay: '0', line: 'yes', endpoint: name, expiration: '300', retry_interval: '20', forbidden_retry_interval: '60', fatal_retry_interval: '120', max_retries: '1000000', auth_rejection_permanent: 'no', ...route,
    }],
  ];
}

const REFUSED = 'The SIP provider refused the call';
/** Why nobody picked up, from the phone network's cause codes. Empty: they just did not. */
function whyNot(cause: number, rang: boolean): string {
  if (cause === 17) return 'The line was busy';
  if ([1, 22, 28].includes(cause)) return 'The provider says this number does not exist';
  if (cause === 21) return rang ? 'They declined the call' : REFUSED;
  return rang || [0, 16, 18, 19].includes(cause) ? '' : 'The SIP provider could not connect the call';
}

/**
 * Calls on SIP accounts. Our own phone system (pbx.ts) is signed in to the provider and tells us what happens; the browser's side
 * comes to it through the CRM. Every call is a bridge there, with the browser on one side and the customer on the other.
 */
export class SipCalls implements PbxListener {
  private states = new Map<string, string>();
  /** What was sent to the phone system for each account, to see what changed. */
  private sent = new Map<string, { parts: string; at: number }>();
  private syncing: Promise<unknown> = Promise.resolve();
  /** One-time words with which a browser finds its call. */
  private tokens = new Map<string, string>();
  private news: Promise<unknown> = Promise.resolve();
  private timers = new Map<string, NodeJS.Timeout>();
  private rang = new Set<string>();
  /** Calls on hold, with the sound the customer hears. */
  private held = new Map<string, string | null>();
  private jobs = new Map<string, (ok: boolean) => void>();

  /** Calls that are being recorded from their first to their last word. */
  private taping = new Set<string>();
  /** AI agents that take a call as soon as the welcome message ends. */
  private planned = new Map<string, Agent>();
  readonly agentCalls: AgentCalls;

  constructor(private sql: Sql, private phones: PhoneService, private pbx: Pbx | null, private log: (msg: string, err: unknown) => void, private audio: { connect?: VoiceConnect; host: string; port: number }) {
    this.agentCalls = new AgentCalls(sql, phones.agents, (id, how, why) => this.run(() => this.agentDone(id, how, why)), log, audio.port, audio.connect);
  }
  start() { this.pbx?.start(this); }
  stop() { this.agentCalls.close(); this.pbx?.stop(); for (const t of this.timers.values()) clearTimeout(t); }
  /** Waits for what is going on right now. */
  async idle() {
    await this.syncing;
    // news can lead to more news
    for (let n; n !== this.news;) { n = this.news; await n; }
    await this.agentCalls.idle();
  }

  private get box(): Pbx {
    if (!this.pbx) throw new HttpError(503, 'SIP needs the phone system that runs next to the CRM on your server. It is not set up here.');
    if (!this.pbx.up) throw new HttpError(503, 'The CRM’s phone system is starting. Try again in a minute.');
    return this.pbx;
  }
  private ask(method: string, path: string, query?: Record<string, string | number | undefined>, body?: unknown) { return this.box.request(method, path, query, body); }
  /** For things that may be over already. */
  private async quietly(method: string, path: string, query?: Record<string, string | number | undefined>) { await this.ask(method, path, query).catch(() => {}); }

  // ---- signing in ----
  up() {
    this.sent.clear(); this.states.clear();
    this.run(async () => {
      await this.ask('PUT', '/applications/crm/eventFilter', {}, { allowed: NEWS.map((type) => ({ type })) });
      await this.sync();
      await this.pickUpAgain();
    });
  }
  /** Makes the phone system's accounts the same as ours. */
  sync(): Promise<void> {
    const p = this.syncing.then(() => this.syncNow());
    this.syncing = p.catch((e) => this.log('sending the SIP accounts to the phone system failed', e));
    return p;
  }
  private async syncNow() {
    if (!this.pbx?.up) return;
    const want = new Map((await this.phones.accounts.sipConnections()).map((c) => [nameOf(c.id), accountParts(c)]));
    const there: string[] = (await this.ask('GET', '/endpoints/PJSIP')).map((e: { resource: string }) => e.resource).filter((n: string) => /^a[0-9a-f]{32}$/.test(n));
    const url = (type: string, name: string) => `/asterisk/config/dynamic/res_pjsip/${type}/${name}`;
    for (const name of there) {
      const parts = want.get(name);
      if (parts && this.sent.get(name)?.parts === JSON.stringify(parts)) { want.delete(name); continue; }
      // signs out first, so a changed login is tried right away
      for (const type of ['registration', 'identify', 'endpoint', 'aor', 'auth']) await this.quietly('DELETE', url(type, name));
      this.sent.delete(name); this.states.delete(name);
    }
    for (const [name, parts] of want) {
      try {
        for (const [type, fields] of parts) await this.ask('PUT', url(type, name), {}, { fields: Object.entries(fields).map(([attribute, value]) => ({ attribute, value })) });
        this.sent.set(name, { parts: JSON.stringify(parts), at: Date.now() });
      } catch (e) { this.log('a SIP account could not be set up', e); this.states.set(name, 'Refused'); }
    }
  }
  accounts(states: Map<string, string>) {
    const before = JSON.stringify([...this.states].sort());
    for (const name of this.sent.keys()) this.states.set(name, states.get(name) ?? this.states.get(name) ?? '');
    if (before !== JSON.stringify([...this.states].sort())) this.phones.live.toEach(async () => true, 'numbers', {}).catch(() => {});
  }
  /** ok null: still trying. */
  status(c: Pick<Connection, 'id' | 'sip_username' | 'sip_password_enc'>): { ok: boolean | null; text: string } {
    if (!c.sip_username || !c.sip_password_enc) return { ok: false, text: 'Press Edit and fill in the SIP username and password' };
    if (!this.pbx) return { ok: false, text: 'The phone system that signs in to SIP accounts is not set up on this server' };
    if (!this.pbx.up) return { ok: null, text: 'The CRM’s phone system is starting' };
    const s = this.states.get(nameOf(c.id)), age = Date.now() - (this.sent.get(nameOf(c.id))?.at ?? 0);
    if (s === 'Registered') return { ok: true, text: 'Signed in' };
    if (s === 'Rejected') return { ok: false, text: 'The provider did not accept the username, login or password' };
    if (s === 'Refused') return { ok: false, text: 'The SIP server, proxy or domain is not written the right way' };
    return s && age > 12_000 ? { ok: false, text: 'No answer from the SIP server. Check the address, the port and the transport' } : { ok: null, text: 'Signing in' };
  }
  /** After saving: gives the provider a moment to answer, so the admin sees at once if it worked. */
  async tryOut(id: string) {
    await this.sync();
    const find = async () => this.status(await this.phones.accounts.connection(id));
    for (let i = 0; i < 16 && (await find()).ok === null && this.pbx?.up; i++) await new Promise((r) => setTimeout(r, 500));
    return find();
  }

  // ---- the browser's side ----
  /** Lets a person's browser into their call. */
  invite(callId: string) {
    const token = randomBytes(16).toString('hex'), password = this.box.browserPassword;
    this.tokens.set(token, callId);
    setTimeout(() => this.tokens.delete(token), 60_000).unref();
    return { token, password };
  }

  // ---- news from the phone system, one after the other ----
  event(e: PbxEvent) {
    // jobs answer what is being waited for further down in the same line, so they go first
    if (e.type === 'StasisStart' && e.args[0] === 'tool') {
      this.jobs.get(e.args[1])?.(e.args[2] === 'SUCCESS');
      this.quietly('DELETE', `/channels/${enc(e.channel.id)}`);
    } else this.run(() => this.handle(e));
  }
  private run(job: () => Promise<unknown>) { this.news = this.news.then(job).catch((e) => this.log('a SIP call went wrong', e)); }

  private async handle(e: PbxEvent) {
    if (e.type === 'StasisStart') {
      const id: string = e.channel.id, [what, ...a] = (e.args ?? []) as string[];
      const ai = new RegExp(`^ai-(${UUID})$`).exec(id)?.[1];
      if (ai) return this.agentJoins(ai, id);
      if (what === 'in') await this.incoming(id, e.channel.caller?.number ?? '', a);
      else if (what === 'browser') await this.browserJoins(id, a[0]);
      else if (what === 'customer') await this.dialNow(a[0], id);
      else if (what === 'record') await this.ask('POST', `/channels/${enc(id)}/record`, { name: `call-${a[0]}`, format: 'wav', ifExists: 'overwrite' });
      else if (what === 'message') await this.ask('POST', `/channels/${enc(id)}/record`, { name: `voicemail-${a[0]}`, format: 'wav', maxDurationSeconds: 180, maxSilenceSeconds: 8, ifExists: 'overwrite' });
      else if (what === 'listen') await this.ask('POST', `/channels/${enc(id)}/continue`, { context: 'crm-amd', extension: 's', priority: 1 });
      else if (what === 'amd') {
        await this.quietly('DELETE', `/channels/${enc(id)}`);
        if (a[1] === 'HUMAN' || a[1] === 'MACHINE') await this.phones.machine(a[0].slice(3), a[1].toLowerCase());
      }
    } else if (e.type === 'Dial') {
      const id = new RegExp(`^cu-(${UUID})$`).exec(e.peer?.id ?? '')?.[1];
      if (id) await this.customerPhone(id, e.dialstatus);
    } else if (e.type === 'ChannelDestroyed') await this.channelGone(e.channel.id, Number(e.cause) || 0);
    else if (e.type === 'PlaybackFinished') {
      const m = new RegExp(`^(hello|voicemail|hold)-(${UUID})`).exec(e.playback.id);
      if (m?.[1] === 'hello') await this.ring(m[2], 0, true);
      if (m?.[1] === 'voicemail') await this.takeMessage(m[2]);
      if (m?.[1] === 'hold') await this.playHold(m[2]);
    } else if (e.type === 'RecordingFinished') {
      const m = new RegExp(`^(call|voicemail)-(${UUID})$`).exec(e.recording.name);
      if (!m) return;
      // someone who said nothing until the line was closed did not leave a message
      // or it is on the recording of the whole call already, after an AI agent talked to them
      const empty = !e.recording.duration || (m[1] === 'voicemail' && (e.recording.talking_duration <= 1 || this.taping.has(m[2])));
      if (empty) await this.forgetRecording(e.recording.name); else await this.phones.recordingDone(m[2], e.recording.name, e.recording.duration);
      if (m[1] === 'voicemail') await this.drop(channelOf((await this.phones.call(m[2])).customer_sid));
    }
  }
  private drop(channel: string) { return this.quietly('DELETE', `/channels/${enc(channel)}`); }

  private async browserJoins(channel: string, token: string) {
    const callId = this.tokens.get(token);
    this.tokens.delete(token);
    const c = callId ? await this.phones.call(callId).catch(() => null) : null;
    if (!c || !['starting', 'ringing'].includes(c.status)) return this.drop(channel);
    await this.sql`update phone_calls set agent_sid = ${`sip:${channel}`} where id = ${c.id}`;
    await this.ask('POST', `/channels/${enc(channel)}/answer`);
    await this.ask('POST', `/bridges/br-${c.id}`, { type: 'mixing' });
    await this.ask('POST', `/bridges/br-${c.id}/addChannel`, { channel });
    if (c.direction === 'out') await this.dial(c); else await this.bringIn(c);
  }

  // ---- calling out ----
  private async dial(c: CallRow) {
    const [go] = await this.sql`update phone_calls set status = 'ringing' where id = ${c.id} and status = 'starting' and ended_by is null returning id`;
    if (!go) return this.over(c.id);
    const channel = channelOf(c.customer_sid);
    try {
      const n = c.number_id ? await this.phones.accounts.number(c.number_id) : null;
      if (!n) throw badRequest('Phone number not found');
      const line = await this.phones.accounts.connection(n.connection_id);
      const via = line.sip_transport === 'udp' ? '' : `;transport=${line.sip_transport}`;
      await this.ask('POST', '/channels/create', { endpoint: `PJSIP/${nameOf(line.id)}/sip:${dialed(c.phone, line)}@${line.sip_domain}${via}`, app: 'crm', appArgs: `customer,${c.id}`, channelId: channel });
      await this.phones.callChanged(c.id);
    } catch (e) { await this.notPlaced(c, e); }
  }
  /** Their channel is ready: now their phone can ring. They are in the bridge first, so the sound a provider plays before anyone answers is heard. */
  private async dialNow(callId: string, channel: string) {
    const c = await this.phones.call(callId);
    if (c.status !== 'ringing') return this.drop(channel);
    try {
      await this.ask('POST', `/bridges/br-${callId}/addChannel`, { channel });
      await this.ask('POST', `/channels/${channel}/dial`, { timeout: 45 });
    } catch (e) { await this.notPlaced(c, e); }
  }
  private async notPlaced(c: CallRow, e: unknown) {
    if (!(e instanceof HttpError)) this.log('placing a SIP call failed', e);
    await this.failed(c, e instanceof HttpError ? e.message : 'The call could not be placed');
    await this.drop(channelOf(c.customer_sid));
    await this.phones.finish(c.id);
    await this.over(c.id);
  }
  private async failed(c: CallRow, why: string) {
    await this.phones.step(c.id, why);
    this.phones.live.toUsers([c.user_id!], 'call_failed', { callId: c.id, error: why });
  }
  private async customerPhone(callId: string, status: string) {
    if (status === 'RINGING' || status === 'PROGRESS') {
      // providers that send their own ringing sound: ours stops
      if (status === 'PROGRESS') await this.quietly('DELETE', `/playbacks/tone-${callId}`);
      if (this.rang.has(callId)) return;
      this.rang.add(callId);
      if (status === 'RINGING') await this.quietly('POST', `/bridges/br-${callId}/play`, { media: 'tone:ring;tonezone=us', playbackId: `tone-${callId}` });
      await this.phones.step(callId, 'Their phone is ringing');
      await this.phones.callChanged(callId);
    } else if (status === 'ANSWER') {
      await this.quietly('DELETE', `/playbacks/tone-${callId}`);
      const [up] = await this.sql`update phone_calls set status = 'active', answered_at = now() where id = ${callId} and status in ('starting', 'ringing') returning id`;
      if (!up) return;
      await this.phones.step(callId, 'Picked up');
      const c = await this.phones.call(callId), n = c.number_id ? await this.phones.accounts.number(c.number_id) : null;
      await this.snoop(c, 'am', { spy: 'in', app: 'crm', appArgs: `listen,${callId}` });
      if (n?.record) await this.record(c);
      if (n?.record && n.notice) {
        const media = await this.sound(c.project_id, 'notice');
        if (media) {
          // both sides hear it, so our side knows when to start talking
          const played = await this.ask('POST', `/bridges/br-${callId}/play`, { media, playbackId: `notice-${callId}` }).then(() => true, () => false);
          await this.phones.step(callId, played ? 'Recording notice played' : 'The recording notice could not play');
        }
      }
      await this.phones.callChanged(callId);
    }
  }
  /** A second ear on the customer's line: for the recording, and to tell a person from a machine. */
  private async snoop(c: CallRow, as: 'am' | 'sn' | 'vm', q: Record<string, string>) {
    try { await this.ask('POST', `/channels/${enc(channelOf(c.customer_sid))}/snoop/${as}-${c.id}`, q); return true; } catch (e) { if (!gone(e)) this.log('listening in on a SIP call failed', e); return false; }
  }
  private async record(c: CallRow) {
    if (this.taping.has(c.id)) return;
    this.taping.add(c.id);
    if (!await this.snoop(c, 'sn', { spy: 'both', app: 'crm', appArgs: `record,${c.id}` })) { this.taping.delete(c.id); await this.phones.step(c.id, 'Recording could not start'); }
  }

  // ---- being called ----
  private async incoming(channel: string, from: string, [endpoint, exten, to]: string[]) {
    const user = (x: string) => /^(?:sips?:)?([^@:;]+)/.exec(x ?? '')?.[1] ?? '';
    const n = await this.phones.accounts.sipNumber(idOf(endpoint.replace(/^PJSIP\//, '')), [user(to), user(exten)]);
    if (!n?.project_id) return this.drop(channel);
    const c = await this.phones.logIncoming(n, from, `sip:${channel}`);
    const straight = await this.phones.straightToVoicemail(c, n);
    const agent = await this.phones.muted(c) ? null : await this.phones.agents.takes(n.project_id, straight ? 'closed' : 'at once');
    if (straight && !agent) { await this.phones.step(c.id, straight); return this.voicemail(c.id); }
    // gets on the line while they hear the welcome message
    if (agent) { this.planned.set(c.id, agent); this.prepare(c, agent, n).catch(() => {}); }
    const hello = [await this.sound(n.project_id, 'welcome'), n.record && n.notice ? await this.sound(n.project_id, 'notice') : null].filter((x) => x !== null);
    if (!hello.length) { await this.ask('POST', `/channels/${enc(channel)}/ring`); return this.ring(c.id, 0); }
    await this.ask('POST', `/channels/${enc(channel)}/answer`);
    await this.ask('POST', `/channels/${enc(channel)}/play`, { media: hello.join(','), playbackId: `hello-${c.id}` });
  }
  /** The caller hears ringing while the screens of this turn's people ring. After a greeting the phone network no longer makes that sound, so we do. */
  private async ring(callId: string, stage: number, tone = false): Promise<void> {
    const c = await this.phones.call(callId), again = !!c.agent_id;
    if (c.status !== 'ringing') return;
    const planned = this.planned.get(callId);
    if (planned) { this.planned.delete(callId); return this.toAgent(c, planned); }
    if (tone) await this.quietly('POST', `/channels/${enc(channelOf(c.customer_sid))}/play`, { media: 'tone:ring;tonezone=us', playbackId: `tone-${callId}` });
    // the AI agent wanted to put them through, or was cut off, while the office is closed
    if (again && stage === 0 && !await this.isOpen(c)) return this.voicemail(callId);
    const seconds = this.phones.beingAnswered(c) ? 0 : await this.phones.ringTurn(c, stage);
    if (seconds === null) {
      const agent = again ? null : await this.phones.agents.takes(c.project_id, 'unanswered');
      return agent ? this.toAgent(c, agent) : this.voicemail(callId);
    }
    this.timers.set(callId, setTimeout(() => this.run(() => this.ring(callId, seconds ? stage + 1 : stage)), (seconds || 2) * 1000));
  }
  // ---- AI agents ----
  private async isOpen(c: CallRow) { const n = c.number_id ? await this.phones.accounts.number(c.number_id) : null; return !n || isOpen(n.hours, n.time_zone); }
  private prepare(c: CallRow, agent: Agent, n: Pick<PhoneNumber, 'hours' | 'time_zone'>) { return this.agentCalls.prepare(c, agent, { open: isOpen(n.hours, n.time_zone), timeZone: n.time_zone }); }
  /** Waits for the AI outside the line of news, so other calls go on meanwhile. The caller hears the greeting or ringing until then. */
  private async toAgent(c: CallRow, agent: Agent) {
    const n = c.number_id ? await this.phones.accounts.number(c.number_id) : null;
    if (!n) return this.voicemail(c.id);
    this.prepare(c, agent, n).then(() => this.run(() => this.agentIn(c.id, agent)), (e) => this.run(async () => {
      this.log('an AI agent could not take a call', e);
      if ((await this.phones.call(c.id)).status !== 'ringing') return;
      await this.sql`update phone_calls set agent_id = ${agent.id} where id = ${c.id}`; // not tried again on this call
      await this.phones.step(c.id, `${agent.name} (AI) could not answer: ${(e as Error).message}`);
      await this.ring(c.id, this.wasRung(await this.phones.call(c.id)) ? 99 : 0, true);
    }));
  }
  private wasRung(c: CallRow) { return c.steps.some((x) => x.t.startsWith('Rang ') || x.t === 'Nobody was available to ring'); }
  private async agentIn(callId: string, agent: Agent) {
    if (!await this.phones.agentAnswers(callId, agent)) {
      this.agentCalls.drop(callId);
      // a person pressed Answer at the same moment. Should their browser not get through, it goes on from here.
      return this.ring(callId, 99);
    }
    const c = await this.phones.call(callId), channel = channelOf(c.customer_sid);
    try {
      for (const x of ['tone', 'hello']) await this.quietly('DELETE', `/playbacks/${x}-${callId}`);
      await this.ask('POST', `/channels/${enc(channel)}/answer`);
      await this.ask('POST', `/bridges/br-${callId}`, { type: 'mixing' });
      await this.ask('POST', `/bridges/br-${callId}/addChannel`, { channel });
      const line = await this.agentCalls.line(callId);
      if (line) await this.ask('POST', '/channels/externalMedia', { app: 'crm', channelId: `ai-${callId}`, external_host: `${this.audio.host}:${line.port}`, encapsulation: 'audiosocket', transport: 'tcp', format: 'slin', data: line.word });
    } catch (e) {
      if (gone(e)) return; // they hung up in that very second, which ends the call
      this.log('connecting an AI agent failed', e);
      return this.agentDone(callId, 'failed', 'The sound did not reach the AI agent');
    }
    const n = c.number_id ? await this.phones.accounts.number(c.number_id) : null;
    if (n?.record) await this.record(c);
  }
  /** The channel with the AI's sound is there. */
  private async agentJoins(callId: string, channel: string) {
    if (!this.agentCalls.agentOf(callId)) return this.drop(channel);
    await this.ask('POST', `/bridges/br-${callId}/addChannel`, { channel });
    void this.agentCalls.begin(callId).catch((e) => this.log('an AI agent could not start talking', e));
  }
  /** The AI agent said goodbye, wants a person to take over, or is gone. */
  private async agentDone(callId: string, how: 'hangup' | 'transfer' | 'failed', why = '') {
    const c = await this.phones.call(callId);
    this.agentCalls.drop(callId);
    if (c.status !== 'active' || c.user_id !== c.agent_id) return;
    if (how === 'hangup') {
      await this.sql`update phone_calls set ended_by = coalesce(ended_by, 'us') where id = ${callId}`;
      return this.end(c);
    }
    await this.agentOut(c, how === 'transfer' ? 'The AI agent is putting them through' : `The AI agent stopped: ${why}`);
    await this.ring(callId, 0, true);
  }
  private async agentOut(c: CallRow, step: string) {
    if (!await this.phones.agentLeaves(c.id, step)) return;
    await this.quietly('POST', `/bridges/br-${c.id}/removeChannel`, { channel: channelOf(c.customer_sid) });
    await this.drop(`ai-${c.id}`);
    await this.quietly('DELETE', `/bridges/br-${c.id}`);
  }
  private async bringIn(c: CallRow) {
    const channel = channelOf(c.customer_sid);
    try {
      for (const x of ['tone', 'hello']) await this.quietly('DELETE', `/playbacks/${x}-${c.id}`);
      await this.ask('POST', `/channels/${enc(channel)}/answer`);
      await this.ask('POST', `/bridges/br-${c.id}/addChannel`, { channel });
    } catch (e) {
      if (!gone(e)) this.log('answering a SIP call failed', e);
      // they hung up in that very second
      await this.phones.finish(c.id);
      return this.over(c.id);
    }
    await this.phones.answered(c.id);
    const n = c.number_id ? await this.phones.accounts.number(c.number_id) : null;
    if (n?.record) await this.record(c);
    await this.phones.callChanged(c.id);
  }
  async voicemail(callId: string) {
    if (!await this.phones.toVoicemail(callId)) return;
    const c = await this.phones.call(callId), channel = channelOf(c.customer_sid);
    clearTimeout(this.timers.get(callId));
    const media = await this.sound(c.project_id, 'voicemail');
    if (!media) return this.drop(channel);
    for (const x of ['tone', 'hello']) await this.quietly('DELETE', `/playbacks/${x}-${callId}`);
    await this.ask('POST', `/channels/${enc(channel)}/answer`);
    await this.ask('POST', `/channels/${enc(channel)}/play`, { media: `${media},sound:beep`, playbackId: `voicemail-${callId}` });
  }
  private async takeMessage(callId: string) {
    const c = await this.phones.call(callId);
    if (c.status !== 'voicemail') return;
    // some providers send nothing while the caller is quiet. Recording the line itself would stop there, listening in does not.
    await this.quietly('POST', `/channels/${enc(channelOf(c.customer_sid))}/silence`);
    await this.snoop(c, 'vm', { spy: 'in', app: 'crm', appArgs: `message,${callId}` });
  }

  // ---- the end ----
  private async channelGone(channel: string, cause: number) {
    const sid = `sip:${channel}`;
    const [c] = await this.sql<{ id: string; status: string; direction: string; answered: boolean; ours: boolean; ended_by: string | null }[]>`
      select id, status, direction, answered_at is not null as answered, agent_sid = ${sid} as ours, ended_by from phone_calls where customer_sid = ${sid} or agent_sid = ${sid}`;
    if (!c) return;
    if (c.ours) {
      if (c.status === 'ended') return;
      // pressed Answer, but their browser fell away before it was connected: it goes on ringing
      if (c.direction === 'in' && c.status === 'ringing') return;
      await this.sql`update phone_calls set ended_by = coalesce(ended_by, 'us') where id = ${c.id}`;
      return this.end(await this.phones.call(c.id));
    }
    if (c.direction === 'in') await this.phones.callerGone(sid);
    else {
      if (!c.answered && !c.ended_by) {
        const rang = this.rang.has(c.id), why = whyNot(cause, rang);
        if (why && !rang && cause !== 17) await this.failed(await this.phones.call(c.id), why); else if (why) await this.phones.step(c.id, why);
      }
      await this.sql`update phone_calls set ended_by = coalesce(ended_by, 'them') where id = ${c.id}`;
      await this.phones.finish(c.id);
    }
    await this.over(c.id);
  }
  /** Ends the customer's side; the phone system then reports the end, which closes the call. */
  async end(c: CallRow) {
    try { await this.ask('DELETE', `/channels/${enc(channelOf(c.customer_sid))}`); }
    catch (e) {
      // not called yet, over already, or the phone system stopped and took the call with it
      if (!gone(e) && !(e instanceof HttpError)) this.log('hanging up a SIP call failed', e);
      await this.phones.finish(c.id);
      await this.over(c.id);
    }
  }
  /** Clears up what is left of a call. */
  private async over(callId: string) {
    clearTimeout(this.timers.get(callId));
    this.timers.delete(callId); this.rang.delete(callId); this.held.delete(callId); this.taping.delete(callId); this.planned.delete(callId);
    this.agentCalls.drop(callId);
    await this.drop(`ai-${callId}`);
    const { agent_sid } = await this.phones.call(callId);
    if (agent_sid) await this.drop(channelOf(agent_sid));
    await this.quietly('DELETE', `/bridges/br-${callId}`);
  }
  /** Is the customer still on the line? null: cannot tell right now. */
  async alive(c: CallRow): Promise<boolean | null> {
    if (!this.pbx) return false;
    if (!this.pbx.up) return null;
    return this.ask('GET', `/channels/${enc(channelOf(c.customer_sid))}`).then(() => true, (e) => (gone(e) ? false : null));
  }
  /** The CRM or the phone system was restarted in the middle of calls. */
  private async pickUpAgain() {
    for (const { id } of await this.sql<{ id: string }[]>`select id from phone_calls where status <> 'ended' and customer_sid like 'sip:%'`) {
      const c = await this.phones.call(id);
      if (await this.alive(c) === false) { await this.phones.finish(id); await this.over(id); }
      else if (c.direction === 'in' && c.agent_id && c.status === 'active' && c.user_id === c.agent_id && !this.agentCalls.agentOf(id)) { await this.agentOut(c, 'The CRM was restarted, so the AI agent had to stop'); await this.voicemail(id); }
      else if (c.direction === 'in' && c.status === 'ringing') await this.voicemail(id);
    }
  }

  // ---- during a call ----
  private during(method: string, path: string, query?: Record<string, string | number>) {
    return this.ask(method, path, query).catch((e) => { throw gone(e) ? badRequest('The call just ended') : e; });
  }
  async hold(c: CallRow, on: boolean) {
    const channel = channelOf(c.customer_sid);
    if (on === this.held.has(c.id)) return;
    if (on) {
      await this.during('POST', `/bridges/br-${c.id}/removeChannel`, { channel });
      this.held.set(c.id, null);
      const media = await this.sound(c.project_id, 'hold');
      if (!this.held.has(c.id)) return;
      this.held.set(c.id, media);
      // some providers end a call on which nothing is sent
      if (media) await this.playHold(c.id); else await this.ask('POST', `/channels/${enc(channel)}/silence`);
    } else {
      this.held.delete(c.id);
      await this.quietly('DELETE', `/playbacks/hold-${c.id}`);
      await this.quietly('DELETE', `/channels/${enc(channel)}/silence`);
      await this.during('POST', `/bridges/br-${c.id}/addChannel`, { channel });
    }
  }
  private async playHold(callId: string) {
    const media = this.held.get(callId);
    if (media) await this.quietly('POST', `/channels/${enc(channelOf((await this.phones.call(callId)).customer_sid))}/play`, { media, playbackId: `hold-${callId}` });
  }
  async keys(c: CallRow, digits: string) { await this.during('POST', `/channels/${enc(channelOf(c.customer_sid))}/dtmf`, { dtmf: digits, duration: 120, between: 80 }); }

  // ---- sound files ----
  /** A greeting as something the phone system can play, or null when it is off. */
  private async sound(projectId: string, kind: GreetingKind): Promise<string | null> {
    try {
      const g = await this.phones.greetings.pieces(projectId, kind);
      if (!g) return null;
      const there = (f: string) => stat(join(this.box.dir, f)).then(() => true, () => false);
      if (g !== 'music' && 'words' in g) {
        const name = `say/${createHash('sha256').update(g.words).digest('hex').slice(0, 40)}`;
        if (!await there(`${name}.wav16`)) { await writeFile(join(this.box.dir, `${name}.txt`), g.words); await this.job('say', basename(name)); }
        return `sound:${this.box.dir}/${name}`;
      }
      const name = g === 'music' ? 'play/music' : `play/${basename(g.file, '.wav')}`, file = join(this.box.dir, `${name}.wav`);
      if (!await there(`${name}.wav`)) { if (g === 'music') await writeFile(file, holdMusic()); else await copyFile(g.file, file); }
      return `sound:${this.box.dir}/${name}`;
    } catch (e) { this.log(`the ${kind} greeting could not be prepared`, e); return null; }
  }
  /** The finished recording as MP3. */
  async recording(name: string): Promise<Buffer> {
    const file = join(this.box.dir, 'rec', `${name}.mp3`);
    const read = () => readFile(file).catch(() => null);
    let data = await read();
    if (!data) { await this.job('mp3', name); data = await read(); }
    if (!data) throw new Error('The recording is missing');
    return data;
  }
  async forgetRecording(name: string) { for (const x of ['wav', 'mp3']) await rm(join(this.box.dir, 'rec', `${name}.${x}`), { force: true }); }
  /** Runs one of the small programs next to the phone system (deploy/phone). */
  private job(program: 'say' | 'mp3', file: string): Promise<void> {
    const id = randomUUID();
    return new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`${program} took too long`)), 300_000);
      this.jobs.set(id, (good) => { clearTimeout(timer); if (good) ok(); else fail(new Error(`${program} did not work`)); });
      this.ask('POST', '/channels', { endpoint: `Local/${program}@crm-tools`, app: 'crm', appArgs: 'job', timeout: -1 }, { variables: { NAME: file, JOB: id } }).catch((e) => { clearTimeout(timer); fail(e); });
    }).finally(() => this.jobs.delete(id));
  }
}
