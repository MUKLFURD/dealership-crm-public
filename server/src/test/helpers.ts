import { writeFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { createDb, type Sql } from '../db.js';
import { migrate } from '../migrate.js';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import type { FolderMail, MailTransport, IncomingMail, OutgoingMail } from '../modules/email/transport.js';
import type { DraftRequest, LlmProvider } from '../modules/ai/providers.js';
import type { ChatRequest } from '../modules/assistant/chat.js';
import type { PhoneFetch } from '../modules/phone/twilio.js';
import type { VoiceConnect, VoiceEvents } from '../modules/phone/agent-talk.js';
import { PbxError, type Pbx, type PbxEvent, type PbxListener } from '../modules/phone/pbx.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://crm:crm@localhost:5432/crm_test';

export const config: Config = {
  databaseUrl: TEST_DB, appSecret: 'test-secret-test-secret-test-secret-123', publicUrl: 'http://localhost:3000',
  port: 0, uploadDir: '/tmp/crm-test-uploads', imapPollSeconds: 60, phoneDir: '/tmp/crm-test-phone', phoneAudioHost: '127.0.0.1', phoneAudioPort: 0,
};

export async function freshDb(): Promise<Sql> {
  const sql = createDb(TEST_DB);
  await sql.unsafe('drop schema public cascade; create schema public;');
  await migrate(sql, () => {});
  return sql;
}

export class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  copies: { mail: OutgoingMail; to: string; messageId: string }[] = [];
  inbox: IncomingMail[] = [];
  private n = 0;
  async send(_s: unknown, mail: OutgoingMail) {
    this.sent.push(mail);
    return { messageId: `<out-${++this.n}@crm.test>` };
  }
  async sendCopy(_s: unknown, mail: OutgoingMail, to: string, messageId: string) { this.copies.push({ mail, to, messageId }); }
  async verify() {}
  async verifyImap() {}
  async fetchNew(_s: unknown, uidValidity: string | null, sinceUid: number) {
    if (uidValidity !== '1') return { uidValidity: '1', latestUid: 0, messages: [] };
    const messages = this.inbox.filter((m) => m.uid > sinceUid);
    return { uidValidity: '1', latestUid: Math.max(sinceUid, ...messages.map((m) => m.uid)), messages };
  }
  folders: Record<'inbox' | 'sent', FolderMail[]> = { inbox: [], sent: [] };
  async copyFolder(_s: unknown, folder: 'inbox' | 'sent', since: Date, pick: (v: string, uids: number[]) => Promise<number[]>, each: (m: FolderMail) => Promise<void>) {
    const all = this.folders[folder].filter((m) => m.date >= since);
    for (const uid of await pick('1', all.map((m) => m.uid))) await each(all.find((m) => m.uid === uid)!);
  }
  async fetchFile(_s: unknown, folder: 'inbox' | 'sent', _v: string, uid: number, index: number) {
    const f = this.folders[folder].find((m) => m.uid === uid)?.files[index];
    return f ? { filename: f.name, content: Buffer.from('file content') } : null;
  }
}

export class FakeProvider implements LlmProvider {
  name = 'fake';
  model = 'fake-1';
  calls: DraftRequest[] = [];
  /** Body to answer with instead of the usual one. */
  body: string | null = null;
  async draft(req: DraftRequest) {
    this.calls.push(req);
    if (this.body !== null) return { subject: 'About your inquiry', body: this.body };
    const isReply = req.user.includes("Write a reply");
    return { subject: isReply ? 'Re: test' : 'About your inquiry', body: isReply ? 'Reply body' : 'First email body' };
  }
}

/** Stands in for Open-Meteo: answers geocoding and forecast calls, and records the URLs. */
export class FakeWeather {
  urls: string[] = [];
  code = 0;
  temp = 71.6;
  fetch = async (url: string) => {
    this.urls.push(url);
    if (url.includes('geocoding-api')) {
      const name = decodeURIComponent(new URL(url).searchParams.get('name') ?? '');
      const places = [
        { name: 'Springfield', admin1: 'Illinois', latitude: 39.8, longitude: -89.64, timezone: 'America/Chicago' },
        { name: 'Springfield', admin1: 'Missouri', latitude: 37.21, longitude: -93.29, timezone: 'America/Chicago' },
      ];
      return { ok: true, status: 200, json: async () => ({ results: name === 'Springfield' ? places : undefined }) };
    }
    return { ok: true, status: 200, json: async () => ({ current: { temperature_2m: this.temp, weather_code: this.code, is_day: 1 } }) };
  };
}

/** Stands in for Twilio's API: records every request and answers like Twilio does. */
export class FakeTwilio {
  readonly sid = `AC${'a'.repeat(32)}`;
  readonly token = 'twilio-auth-token-for-tests';
  requests: { method: string; path: string; params: Record<string, string | string[]> }[] = [];
  /** Numbers in the account, by their id. */
  numbers: Record<string, any> = {};
  messages: any[] = [];
  /** Path ending -> error code to answer with. */
  errors: Record<string, { status: number; code: number }> = {};
  private n = 0;
  id(prefix: string) { return prefix + (++this.n).toString(16).padStart(32, '0'); }
  addNumber(phone: string, x: Record<string, unknown> = {}) {
    const sid = this.id('PN');
    this.numbers[sid] = { sid, phone_number: phone, friendly_name: phone, capabilities: { sms: true, voice: true }, voice_url: '', sms_url: '', ...x };
    return sid;
  }
  last(path: string) { return [...this.requests].reverse().find((r) => r.path.endsWith(path)); }
  fetch: PhoneFetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET';
    const params: Record<string, string | string[]> = {};
    for (const [k, v] of new URLSearchParams(method === 'GET' ? u.search : init.body ?? '')) params[k] = k in params ? [params[k], v].flat() : v;
    const path = u.pathname.replace(`/2010-04-01/Accounts/${this.sid}`, '');
    this.requests.push({ method, path, params });
    const answer = (status: number, body: any, type = 'application/json') => ({
      ok: status < 300, status, json: async () => body, arrayBuffer: async () => new Uint8Array(Buffer.from(type === 'application/json' ? JSON.stringify(body) : body)).buffer,
      headers: { get: (h: string) => (h === 'content-type' ? type : null) },
    });
    if (init.headers?.authorization !== `Basic ${Buffer.from(`${this.sid}:${this.token}`).toString('base64')}`) return answer(401, { code: 20003, message: 'Authenticate' });
    const bad = Object.keys(this.errors).find((e) => path.endsWith(e));
    if (bad) return answer(this.errors[bad].status, { code: this.errors[bad].code, message: 'raw words from Twilio' });
    if (path === '.json') return answer(200, { sid: this.sid, status: 'active', friendly_name: 'Test account' });
    if (path === '/Keys.json') return answer(201, { sid: this.id('SK'), secret: 'key-secret' });
    if (path === '/Applications.json') return answer(201, { sid: this.id('AP') });
    if (path === '/AvailablePhoneNumbers/US/Local.json') return answer(200, { available_phone_numbers: [{ phone_number: `+1${params.AreaCode}5550163`, locality: 'Columbus', region: 'OH' }] });
    if (u.hostname === 'pricing.twilio.com') return answer(200, { price_unit: 'USD', phone_number_prices: [{ number_type: 'local', base_price: '1.15', current_price: '1.15' }] });
    if (path === '/IncomingPhoneNumbers.json' && method === 'GET') return answer(200, { incoming_phone_numbers: Object.values(this.numbers) });
    if (path === '/IncomingPhoneNumbers.json') return answer(201, this.numbers[this.addNumber(String(params.PhoneNumber))]);
    const num = /^\/IncomingPhoneNumbers\/(PN\w+)\.json$/.exec(path)?.[1];
    if (num) {
      if (method === 'DELETE') { delete this.numbers[num]; return answer(204, null); }
      if (method === 'POST') for (const [k, v] of Object.entries(params)) this.numbers[num][k.replace(/(?!^)([A-Z])/g, '_$1').toLowerCase()] = v;
      return answer(200, this.numbers[num]);
    }
    if (path === '/Messages.json') return answer(method === 'GET' ? 200 : 201, method === 'GET' ? { messages: this.messages, next_page_uri: null } : { sid: this.id('SM'), status: 'queued' });
    if (path.endsWith('/Media.json')) return answer(200, { media_list: [{ sid: 'ME1', content_type: 'image/jpeg' }] });
    if (path.endsWith('/Participants.json')) return answer(201, { call_sid: this.id('CA') });
    if (path.endsWith('.mp3')) return answer(200, 'mp3 bytes of the recording', 'audio/mpeg');
    if (path.includes('/Media/')) return answer(200, 'jpeg bytes', 'image/jpeg');
    return answer(method === 'DELETE' ? 204 : 200, { status: 'completed' });
  };
}

/** Stands in for the phone system: records every request, and keeps the SIP accounts it was sent. */
export class FakePbx implements Pbx {
  up = true;
  dir = '/tmp/crm-test-phone';
  browserUrl = 'ws://127.0.0.1:1/ws';
  browserPassword = 'browser-pass';
  requests: { method: string; path: string; query: Record<string, any> }[] = [];
  objects = new Map<string, Record<string, string>>();
  /** Does the provider accept the login? */
  accept = true;
  /** Channels that are over. */
  gone = new Set<string>();
  listener!: PbxListener;
  /** The sound connection of an AI agent's call, and how much sound came out of it. */
  line: Socket | null = null;
  lineBytes = 0;
  start(l: PbxListener) { this.listener = l; l.up(); }
  stop() {}
  say(e: Record<string, unknown>) { this.listener.event(e as PbxEvent); }
  last(path: string) { return [...this.requests].reverse().find((r) => r.path === path)!; }
  made(name: string) { return Object.fromEntries([...this.objects].filter(([k]) => k.endsWith(`/${name}`)).map(([k, v]) => [k.split('/')[0], v])); }
  async request(method: string, path: string, query: Record<string, any> = {}, body?: any) {
    this.requests.push({ method, path, query });
    if (path === '/endpoints/PJSIP') return [{ resource: 'browser' }, ...[...this.objects.keys()].filter((k) => k.startsWith('endpoint/')).map((k) => ({ resource: k.slice(9) }))];
    const object = /^\/asterisk\/config\/dynamic\/res_pjsip\/(\w+\/\w+)$/.exec(path)?.[1];
    if (object && method === 'DELETE') this.objects.delete(object);
    if (object && method === 'PUT') {
      this.objects.set(object, Object.fromEntries(body.fields.map((f: any) => [f.attribute, f.value])));
      if (object.startsWith('registration/')) setTimeout(() => this.listener.accounts(new Map([[object.slice(13), this.accept ? 'Registered' : 'Rejected']])));
    }
    // the small programs next to it: the voice and the MP3 maker
    if (path === '/channels') {
      const { NAME, JOB } = body.variables;
      if (query.endpoint.startsWith('Local/mp3')) await writeFile(`${this.dir}/rec/${NAME}.mp3`, 'mp3 of the call');
      setTimeout(() => this.say({ type: 'StasisStart', args: ['tool', JOB, 'SUCCESS'], channel: { id: `job-${JOB}` } }));
    }
    if (path === '/channels/externalMedia') {
      const [host, port] = query.external_host.split(':'), word = Buffer.from(query.data.replace(/-/g, ''), 'hex');
      this.line = connect(Number(port), host, () => { this.line!.write(Buffer.concat([Buffer.from([1, 0, 16]), word])); this.say({ type: 'StasisStart', args: [], channel: { id: query.channelId } }); });
      this.line.on('data', (d) => { this.lineBytes += d.length; }).on('error', () => {});
    }
    if (this.gone.has(path.replace('/channels/', ''))) throw new PbxError(404, 'Channel not found');
    return null;
  }
}

/** Stands in for OpenAI's voice model: records what it is sent, and says what a test tells it to. */
export class FakeVoice {
  sent: any[] = [];
  key = '';
  refuse = '';
  closed = false;
  private on!: VoiceEvents;
  connect: VoiceConnect = async (o, on) => {
    if (this.refuse) throw new Error(this.refuse);
    this.key = o.apiKey; this.on = on; this.closed = false;
    return { close: () => { this.closed = true; }, send: (m: any) => { this.sent.push(m); if (m.type === 'session.update') setTimeout(() => this.say({ type: 'session.updated' })); if (m.type === 'session.start') setTimeout(() => this.say({ type: 'session.started' })); } };
  };
  say(m: object) { this.on.message(m); }
  lost(why: string) { this.on.closed(why); }
  of(type: string) { return this.sent.filter((m) => m.type === type); }
  /** One whole answer: some sound, its text, and tools it wants to use. */
  speaks(text: string, tools: { name: string; args?: object }[] = [], ms = 60) {
    const id = `item-${Math.random()}`;
    this.say({ type: 'response.created' });
    if (text) {
      this.say({ type: 'response.output_item.added', item: { id, type: 'message' } });
      this.say({ type: 'response.output_audio.delta', item_id: id, delta: Buffer.alloc(ms * 8, 0x10).toString('base64') });
      this.say({ type: 'response.output_audio_transcript.done', item_id: id, transcript: text });
    }
    this.say({ type: 'response.done', response: { status: 'completed', output: [...(text ? [{ type: 'message', id }] : []), ...tools.map((t, i) => ({ type: 'function_call', name: t.name, call_id: `${id}-${i}`, arguments: JSON.stringify(t.args ?? {}) }))] } });
    return id;
  }
  /** GPT-Live: the model with the tools asks for one. */
  asks(name: string, args: object = {}) {
    const call_id = `call-${Math.random()}`;
    for (const event of [{ type: 'response.created' }, { type: 'response.output_item.done', item: { type: 'function_call', name, call_id, arguments: JSON.stringify(args) } }, { type: 'response.completed' }]) this.say({ type: 'response.event', event });
    return call_id;
  }
  /** GPT-Live: words come with the time they were spoken, and sound comes as fast as it is spoken. */
  live(who: 'caller' | 'agent', text: string, from: number, to: number) { this.say({ type: `session.${who === 'agent' ? 'output' : 'input'}_transcript.delta`, delta: text, start_ms: from, end_ms: to }); }
  sound(ms: number, level = 0x10) { this.say({ type: 'session.output_audio.delta', delta: Buffer.alloc(ms * 8, level).toString('base64') }); }
  hears(text: string) {
    const item_id = `item-${Math.random()}`;
    this.say({ type: 'input_audio_buffer.speech_started' });
    this.say({ type: 'input_audio_buffer.speech_stopped' });
    this.say({ type: 'input_audio_buffer.committed', item_id });
    this.say({ type: 'conversation.item.input_audio_transcription.completed', item_id, transcript: text });
  }
}

export async function setup(o: { pbx?: FakePbx; voice?: FakeVoice; voiceFetch?: typeof fetch; chat?: (req: ChatRequest) => string } = {}) {
  const sql = await freshDb();
  const transport = new FakeTransport();
  const provider = new FakeProvider();
  const weather = new FakeWeather();
  const twilio = new FakeTwilio();
  const { app, services } = await buildApp({ sql, config, transport, providerFactory: () => provider, weatherFetch: weather.fetch, phoneFetch: twilio.fetch, pbx: o.pbx, voiceConnect: o.voice?.connect, voiceFetch: o.voiceFetch,
    chatModelFactory: o.chat && (() => ({ model: 'fake-chat', reply: async (req) => ({ text: o.chat!(req) }) })) });
  await app.ready();
  const admin = await services.core.createUser({ email: 'admin@test.com', name: 'Ada Admin', password: 'admin-password-1', role: 'admin', workspaceId: null });
  const login = async (email: string, password: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    if (r.statusCode !== 200) throw new Error(`login failed: ${r.body}`);
    const c = r.cookies.find((c) => c.name === 'crm_session')!;
    return { cookie: `crm_session=${c.value}` };
  };
  const adminAuth = await login('admin@test.com', 'admin-password-1');
  const call = async (auth: { cookie: string } | null, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: auth ? { cookie: auth.cookie } : {} });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const close = async () => { await services.ai.idle(); await services.phone.idle(); await services.sales.idle(); await app.close(); await sql.end(); };
  return { sql, app, services, transport, provider, weather, twilio, admin, adminAuth, login, call, close };
}

export const settle = async (s: Awaited<ReturnType<typeof setup>>) => {
  await s.services.events.idle();
  await s.services.ai.idle();
};
