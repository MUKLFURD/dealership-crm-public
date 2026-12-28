import { mkdir, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket as WsClient, WebSocketServer, type WebSocket as Ws } from 'ws';
import { linearToUlaw, loudness, Stopwatch, ulawToLinear } from '../modules/phone/agent-line.js';
import { localAddress, Resampler } from '../modules/phone/agent-local.js';
import { FakePbx, FakeVoice, setup } from './helpers.js';

let s: Awaited<ReturnType<typeof setup>>;
let pbx: FakePbx, voice: FakeVoice;
/** What OpenAI's other addresses answer. */
let openAi: (url: string, init: any) => Response;
let asked: { system: string; text: string }[];
beforeEach(async () => {
  pbx = new FakePbx(); voice = new FakeVoice(); asked = [];
  openAi = (url) => Response.json(url.endsWith('/transcriptions') ? { text: 'Wilson Motor, this is Rosa. Hi, is the Civic still there?' } : { value: 'ek_one_time', expires_at: 1, session: {} });
  await rm(pbx.dir, { recursive: true, force: true });
  for (const d of ['play', 'say', 'rec']) await mkdir(`${pbx.dir}/${d}`, { recursive: true });
  s = await setup({ pbx, voice, voiceFetch: (async (url: any, init: any) => openAi(String(url?.url ?? url), init)) as typeof fetch, chat: (r) => { asked.push({ system: r.system, text: r.history[0].content }); return 'FLOW: say hello, ask about the car.'; } });
});
afterEach(async () => { await s.close(); });

const until = async (what: () => unknown, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await what()) return; await new Promise((ok) => setTimeout(ok, 10)); } throw new Error(`waited too long for ${what}`); };
const admin = (method: string, url: string, body?: unknown) => s.call(s.adminAuth, method, url, body);

async function office(set: object = {}) {
  const agent = { mode: 'always', model: 'gpt-realtime-2.1', ...set };
  const project = (await admin('POST', '/api/projects', { name: 'Wilson', dealership: 'Wilson Motor Co' })).body.project.id as string;
  await admin('POST', `/api/projects/${project}/cars`, { year: 2019, make: 'Honda', model: 'Civic', price: 18900, mileage: 41000 });
  const u = await s.services.core.createUser({ email: 'rosa@test.com', name: 'Rosa', password: 'person-password-1', role: 'user', workspaceId: (await s.services.core.workspaces())[0].id });
  await s.services.core.addMember(project, u.id);
  const c = (await admin('POST', '/api/phone/connections', { kind: 'sip', label: 'Provider', server: 'sip.provider.example', username: '5125550111', domain: 'sip.provider.example', password: 'x' })).body.connection;
  const number = (await admin('POST', `/api/phone/connections/${c.id}/numbers`, { from: 'sip', phone: '512 555 0111', label: 'Main line', projectId: project, userIds: [u.id] })).body.number.id as string;
  await admin('PUT', '/api/phone/agents-key', { apiKey: 'sk-calls' });
  const id = (await admin('POST', '/api/phone/agents', { name: 'Mia' })).body.agent.id as string;
  await admin('PATCH', `/api/phone/agents/${id}`, { instructions: 'Answer for [dealership name]. Ask about the car.', opening: 'Hi, this is Mia at [dealership name]. How can I help?', ...agent });
  await admin('PUT', `/api/projects/${project}/members/${id}`, {});
  await admin('PATCH', `/api/users/${id}`, { active: true });
  return { project, agent: id, number, account: `a${c.id.replace(/-/g, '')}`, rosa: { id: u.id, auth: await s.login('rosa@test.com', 'person-password-1') } };
}
type Office = Awaited<ReturnType<typeof office>>;
const news = async (e: Record<string, unknown>) => { pbx.say(e); await s.services.phone.idle(); };
const over = () => news({ type: 'ChannelDestroyed', cause: 16, channel: { id: 'in-1' } });
const call = async (o: Office) => {
  const t = (await s.call(o.rosa.auth, 'GET', `/api/phone/threads?projectId=${o.project}`)).body.threads[0];
  const r = (await s.call(o.rosa.auth, 'GET', `/api/phone/threads/${t.id}`)).body;
  return { ...r.calls[0], thread: r.thread, told: r.calls[0].steps.map((x: { t: string }) => x.t) };
};
/** Someone calls and has heard the welcome message. */
async function comesIn(o: Office) {
  await news({ type: 'StasisStart', args: ['in', `PJSIP/${o.account}`, '5125550111', ''], channel: { id: 'in-1', caller: { number: '5125550142' } } });
  const id = (await call(o)).id as string;
  await news({ type: 'PlaybackFinished', playback: { id: `hello-${id}` } });
  return id;
}
/** ... and the agent said its first words. */
async function talks(o: Office) {
  const id = await comesIn(o);
  await until(() => pbx.line && voice.of('response.create').length + voice.of('session.instructions.append').length);
  await until(() => pbx.lineBytes > 0);
  return id;
}

describe('an AI agent as a member', () => {
  it('starts off, is assigned to projects like anyone, and cannot log in, ring or get leads', async () => {
    const id = (await admin('POST', '/api/phone/agents', { name: 'Mia' })).body.agent.id;
    const u = (await admin('GET', '/api/users')).body.users.find((x: { id: string }) => x.id === id);
    expect(u).toMatchObject({ name: 'Mia', ai: true, active: false, role: 'user' });
    const a = (await admin('GET', '/api/phone/agents')).body;
    expect(a).toMatchObject({ key: null, agents: [{ id, mode: 'unanswered', projects: [] }] });
    expect(a.agents[0].problems).toHaveLength(3);
    await s.sql`update users set active = true where id = ${id}`;
    expect((await s.call(null, 'POST', '/api/auth/login', { email: u.email, password: '' })).status).toBe(401);
    expect((await admin('PATCH', `/api/users/${id}`, { password: 'long-password-1' })).status).toBe(400);
    expect((await admin('PATCH', `/api/users/${id}`, { role: 'admin' })).status).toBe(400);
    const o = await office();
    expect((await s.call(o.rosa.auth, 'GET', '/api/phone/agents')).status).toBe(403);
    expect((await admin('GET', '/api/phone/connections')).body.people.some((p: { id: string }) => p.id === o.agent)).toBe(false);
    expect((await admin('PUT', `/api/phone/numbers/${o.number}/assign`, { userIds: [o.agent] })).status).toBe(400);
    const lead = (await admin('POST', '/api/leads', { projectId: o.project, channel: 'call', first_name: 'Ann', phone: '512 555 0177' })).body.lead.id;
    expect((await admin('PATCH', `/api/leads/${lead}`, { assigned_to: o.agent })).status).toBe(400);
    expect(JSON.stringify((await admin('GET', '/api/phone/agents')).body)).not.toContain('sk-calls');
  });
});

describe('a call the AI agent takes', () => {
  it('answers after the welcome message, looks up the car, and leaves a lead, a transcript and a call back', async () => {
    const o = await office();
    const id = await talks(o);
    // it was on the line before the welcome message ended
    expect(voice.key).toBe('sk-calls');
    const { session } = voice.of('session.update')[0];
    expect(session).toMatchObject({ audio: { input: { format: { type: 'audio/pcmu' } }, output: { format: { type: 'audio/pcmu' }, voice: 'marin' } } });
    expect(session.instructions).toContain('Answer for Wilson Motor Co. Ask about the car.');
    expect(voice.of('response.create')[0].response.instructions).toContain('Hi, this is Mia at Wilson Motor Co.');
    expect(pbx.last(`/bridges/br-${id}/addChannel`).query.channel).toBe(`ai-${id}`);
    expect(pbx.last(`/channels/in-1/snoop/sn-${id}`)).toBeTruthy();

    // the caller's sound reaches the AI, and the other way round
    pbx.line!.write(Buffer.concat([Buffer.from([0x10, 1, 64]), Buffer.alloc(320)]));
    await until(() => voice.of('input_audio_buffer.append').length);
    voice.speaks('Hi, this is Mia. How can I help?');
    await until(() => pbx.lineBytes > 1000);
    voice.hears('Is the Civic still there? This is Ben.');
    // answering and writing down in one go: it does not start to talk again by itself
    voice.speaks('Hi Ben.', [{ name: 'save_caller', args: { first_name: 'Ben' } }]);
    await until(() => voice.of('conversation.item.create').length === 1);
    await new Promise((ok) => setTimeout(ok, 50));
    expect(voice.of('response.create')).toHaveLength(1);
    voice.sent = [voice.of('session.update')[0], voice.of('response.create')[0]];
    voice.speaks('One sec.', [{ name: 'look_up_car', args: { query: 'civic' } }, { name: 'save_caller', args: { first_name: 'Ben', car: '2019 Honda Civic', note: 'Wants to see the Civic on Friday.' } }]);
    await until(() => voice.of('conversation.item.create').length === 2);
    expect(voice.of('conversation.item.create')[0].item.output).toMatch(/2019 Honda Civic, price \$18,900, 41,000 miles/);
    await until(() => voice.of('response.create').length === 2);
    voice.speaks('It is. See you Friday, Ben!', [{ name: 'end_call' }]);
    await until(() => pbx.requests.some((r) => r.method === 'DELETE' && r.path === '/channels/in-1'));
    await over();

    const c = await call(o);
    expect(c).toMatchObject({ status: 'ended', result: 'answered', ai: true, user_name: 'Mia', note: 'Wants to see the Civic on Friday.', thread: { call_back: true, name: 'Ben', car: '2019 Honda Civic' } });
    expect(c.told).toEqual(['Mia (AI) answered', 'Mia hung up']);
    expect(c.transcript.map((x: { who: string }) => x.who)).toEqual(['agent', 'caller', 'agent', 'agent', 'agent']);
    expect((await admin('GET', `/api/leads/${c.thread.lead_id}`)).body.timeline.map((e: { kind: string }) => e.kind).sort()).toEqual(['call', 'inquiry']);
    expect(voice.closed).toBe(true);
  });

  it('stops when the caller talks over it, and does not hang up on someone who goes on talking', async () => {
    const o = await office();
    await talks(o);
    const item = voice.speaks('We have three cars like that and I could tell you a lot about each of them.', [{ name: 'end_call' }], 5000);
    await new Promise((ok) => setTimeout(ok, 300));
    voice.hears('Wait, one more thing.');
    const cut = voice.of('conversation.item.truncate')[0];
    expect(cut.item_id).toBe(item);
    expect(cut.audio_end_ms).toBeGreaterThan(100);
    expect(cut.audio_end_ms).toBeLessThan(700);
    expect(voice.of('conversation.item.create').at(-1).item.output).toContain('Not ended');
    await new Promise((ok) => setTimeout(ok, 50));
    await s.services.phone.idle();
    const c = await call(o);
    expect(c.status).toBe('active');
    expect(c.transcript[0].text).toMatch(/of them…$/);
  });

  it('puts them through to a person, who takes over the same call', async () => {
    const o = await office();
    const id = await talks(o);
    voice.speaks('Sure, one moment.', [{ name: 'transfer_to_person', args: { reason: 'asked for a person' } }]);
    await until(async () => (await call(o)).status === 'ringing');
    await s.services.phone.idle();
    const a = await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${id}/answer`);
    await news({ type: 'StasisStart', args: ['browser', a.body.connect.token], channel: { id: 'browser-1' } });
    expect(pbx.last(`/bridges/br-${id}/addChannel`).query.channel).toBe('in-1');
    // still the one recording from the start
    expect(pbx.requests.filter((r) => r.path.endsWith(`/snoop/sn-${id}`))).toHaveLength(1);
    await over();
    const c = await call(o);
    expect(c).toMatchObject({ result: 'answered', user_name: 'Rosa', ai: true, thread: { call_back: false } });
    expect(c.told).toEqual(['Mia (AI) answered', 'The AI agent is putting them through', 'Rang Rosa', 'Rosa answered', 'They hung up']);
  });

  it('falls back to people and voicemail when the AI cannot be reached or breaks off', async () => {
    const o = await office();
    voice.refuse = 'OpenAI did not accept the API key';
    const id = await comesIn(o);
    await until(async () => (await call(o)).told.includes('Rang Rosa'));
    expect((await call(o)).told[0]).toBe('Mia (AI) could not answer: OpenAI did not accept the API key');
    await s.services.phone.sip.voicemail(id);
    await over();
    expect((await call(o)).result).toBe('missed');
    await s.sql`delete from phone_calls`;

    voice.refuse = '';
    await talks(o);
    voice.lost('gone');
    await until(async () => (await call(o)).told.includes('Rang Rosa'));
    expect(await call(o)).toMatchObject({ status: 'ringing', told: ['Mia (AI) answered', 'The AI agent stopped: gone', 'Rang Rosa'] });
  });

  it('only takes the calls it is meant for', async () => {
    const o = await office({ mode: 'unanswered' });
    // people ring first; when nobody is there, it answers
    await s.call(o.rosa.auth, 'PUT', '/api/phone/me', { ringMe: false });
    await talks(o);
    expect((await call(o)).told).toEqual(['Nobody was available to ring', 'Mia (AI) answered']);
    await over();
    const next = async () => { await s.sql`delete from phone_calls`; voice.sent = []; await comesIn(o); await new Promise((ok) => setTimeout(ok, 100)); await s.services.phone.idle(); const c = await call(o); await over(); return c; };
    const closed = Array.from({ length: 7 }, () => ({ on: false, from: '09:00', to: '10:00' }));
    await admin('PATCH', `/api/phone/numbers/${o.number}`, { hours: closed });
    expect((await next()).ai).toBe(true);
    expect(voice.of('session.update')[0].session.tools.map((t: { name: string }) => t.name)).not.toContain('transfer_to_person');
    await admin('PATCH', `/api/phone/agents/${o.agent}`, { mode: 'closed' });
    expect((await next()).ai).toBe(true);
    await admin('PATCH', `/api/phone/numbers/${o.number}`, { hours: null });
    expect((await next()).ai).toBe(false);

    // never without the welcome message that announces it, when turned off, or for muted people
    await admin('PATCH', `/api/phone/agents/${o.agent}`, { mode: 'always' });
    await admin('PUT', `/api/projects/${o.project}/greetings/welcome`, { is_on: false });
    expect((await next()).ai).toBe(false);
    expect((await admin('GET', '/api/phone/agents')).body.agents[0].problems[0]).toMatch(/^The welcome message of Wilson is off/);
    await admin('PUT', `/api/projects/${o.project}/greetings/welcome`, { is_on: true });
    await admin('PATCH', `/api/users/${o.agent}`, { active: false });
    expect((await next()).ai).toBe(false);
    await admin('PATCH', `/api/users/${o.agent}`, { active: true });
    await s.sql`update phone_threads set muted_until = now() + interval '1 day'`;
    expect((await next()).ai).toBe(false);
  });
});

describe('GPT-Live, which listens while it speaks', () => {
  const live = { model: 'gpt-live-1.2' };
  it('answers from what it knows, lets a second model write things down, and hangs up after its last word', async () => {
    const o = await office(live);
    await talks(o);
    const { session } = voice.of('session.start')[0];
    expect(session).toMatchObject({ model: 'gpt-live-1.2', speech_eagerness: 'high', audio: { format: { type: 'audio/pcmu', rate: 8000 }, output: { voice: 'marin' } }, delegation: { type: 'responses', responses: { reasoning: { effort: 'none' } } } });
    expect(session.instructions).toContain('- 2019 Honda Civic, $18,900, 41,000 miles');
    expect(session.instructions).not.toMatch(/look_up_car|save_caller|end_call/);
    expect(session.delegation.responses.tools.map((t: { name: string }) => t.name)).toEqual(['look_up_car', 'save_caller', 'transfer_to_person', 'end_call']);
    expect(voice.of('session.instructions.append')[0].content).toContain('<say>Hi, this is Mia at Wilson Motor Co. How can I help?</say>');
    // it hears the caller all the time, also silence
    await until(() => voice.of('session.input_audio.append').length > 3);

    voice.live('agent', 'We still have', 1000, 1500);
    voice.live('caller', 'Mm-hm.', 1500, 1700);
    voice.live('agent', ' the Civic.', 1600, 2200);
    voice.live('caller', 'I am Ben.', 3000, 3500);
    const id = voice.asks('save_caller', { first_name: 'Ben', car: '2019 Honda Civic', note: 'Wants the Civic.' });
    await until(() => voice.of('response.create').length === 1);
    expect(voice.of('response.item.create')).toMatchObject([{ item: { type: 'function_call_output', call_id: id, output: 'Saved.' } }]);

    // still talking when it asks to hang up, and the caller has one more question
    voice.asks('end_call');
    voice.live('caller', ' One more thing', 4000, 4500);
    expect(voice.of('response.item.create')[1].item.output).toContain('Not ended');
    await new Promise((ok) => setTimeout(ok, 50));
    expect((await call(o)).status).toBe('active');
    voice.asks('end_call');
    voice.sound(1200);
    await new Promise((ok) => setTimeout(ok, 1500));
    expect(pbx.requests.some((r) => r.method === 'DELETE' && r.path === '/channels/in-1')).toBe(false);
    await until(() => pbx.requests.some((r) => r.method === 'DELETE' && r.path === '/channels/in-1'));
    await over();
    const c = await call(o);
    expect(c).toMatchObject({ result: 'answered', ai: true, note: 'Wants the Civic.', thread: { name: 'Ben' } });
    expect(c.transcript).toEqual([{ who: 'agent', text: 'We still have the Civic.' }, { who: 'caller', text: 'Mm-hm.I am Ben. One more thing' }]);
    expect(voice.of('session.close')).toHaveLength(1);
  });
  it('puts callers through, falls back when it stops, and leaves out settings older versions do not have', async () => {
    const o = await office({ ...live, pace: 'calm' });
    await talks(o);
    expect(voice.of('session.start')[0].session.speech_eagerness).toBe('medium');
    voice.asks('transfer_to_person', { reason: 'asked for a person' });
    await until(async () => (await call(o)).status === 'ringing');
    await over();
    await s.sql`delete from phone_calls`;
    voice.sent = [];
    await admin('PATCH', `/api/phone/agents/${o.agent}`, { model: 'gpt-live-1.1' });
    await talks(o);
    expect(voice.of('session.start')[0].session).not.toHaveProperty('speech_eagerness');
    voice.say({ type: 'session.closed', reason: 'expired' });
    await until(async () => (await call(o)).told.includes('Rang Rosa'));
    expect((await call(o)).told[1]).toBe('The AI agent stopped: OpenAI ended the conversation');
  });
  it('is tried out through a connection the server makes', async () => {
    const o = await office(live);
    let to = '', body: any;
    openAi = (u, init) => { to = u; body = JSON.parse(init.body); return Response.json({ session: { id: 'x' }, transport: { type: 'webrtc', sdp: 'their answer' } }); };
    const r = await admin('POST', `/api/phone/agents/${o.agent}/try`, { projectId: o.project, offer: 'our offer' });
    expect(r.body.answer).toBe('their answer');
    expect(to).toMatch(/\/v1\/live\/sessions$/);
    expect(body.transport).toEqual({ type: 'webrtc', sdp: 'our offer' });
    expect(body.session.audio).toEqual({ output: { voice: 'marin' } });
    expect((await admin('POST', `/api/phone/agents/${o.agent}/try`, { projectId: o.project })).status).toBe(400);
  });
});

describe('how long callers wait', () => {
  const frame = (level: number) => Buffer.alloc(160, level), LOUD = 0x10, SILENT = 0xff;
  it('counts from the last word to the first sound of the answer, and nothing else', () => {
    const w = new Stopwatch();
    let t = 0;
    const go = (ms: number, caller: number, agent: number) => { for (const end = t + ms; t < end; t += 20) { w.caller(frame(caller), t); w.agent(frame(agent), t); } };
    go(1000, SILENT, LOUD); // its first words answer nobody
    go(600, SILENT, SILENT);
    go(1000, LOUD, SILENT); go(400, SILENT, SILENT); go(500, LOUD, SILENT); // someone who pauses
    go(700, SILENT, SILENT);
    go(500, SILENT, LOUD); go(200, SILENT, SILENT); go(500, SILENT, LOUD); // an answer with a pause in it
    go(800, SILENT, SILENT); go(20, LOUD, SILENT); go(300, SILENT, SILENT); go(500, SILENT, LOUD); // a click on the line
    expect(w.waits).toEqual([720]);
  });
  it('is kept with the call and summed up for each model', async () => {
    const o = await office({ model: 'gpt-live-1.2' });
    await talks(o);
    const say = async (ms: number, level: number) => { for (let i = 0; i < ms; i += 20) { pbx.line!.write(Buffer.concat([Buffer.from([0x10, 1, 64]), ulawToLinear(frame(level))])); await new Promise((ok) => setTimeout(ok, 20)); } };
    await say(300, LOUD);
    await say(300, SILENT);
    voice.sound(100);
    await new Promise((ok) => setTimeout(ok, 100));
    await over();
    const { waits } = await call(o);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(280);
    expect(waits[0]).toBeLessThan(600);
    expect((await admin('GET', '/api/phone/agents')).body.agents[0].speeds).toEqual([{ model: 'gpt-live-1.2', calls: 1, typical: waits[0], slow: waits[0] }]);
  });
  it('measures the way to OpenAI', async () => {
    await office();
    openAi = () => Response.json({}, { headers: { 'openai-processing-ms': '5000' } });
    expect((await admin('GET', '/api/phone/agents-distance')).body).toEqual({ ms: 0 });
    openAi = () => Response.json({}, { status: 401 });
    expect((await admin('GET', '/api/phone/agents-distance')).status).toBe(400);
  });
});

describe('learning and trying out', () => {
  it('turns real calls into text and writes a guide from them, which the agent then follows', async () => {
    const o = await office();
    const t = (await s.call(o.rosa.auth, 'POST', '/api/phone/threads', { projectId: o.project, phone: '512 555 0142' })).body.id;
    const dir = s.services.phone.greetings.dir(o.project);
    await mkdir(dir, { recursive: true });
    await (await import('node:fs/promises')).writeFile(`${dir}/x.mp3`, 'mp3');
    const [c] = await s.sql`insert into phone_calls (thread_id, number_id, direction, status, result, seconds, user_id, recording_file, recording_mime) values (${t}, ${o.number}, 'in', 'ended', 'answered', 95, ${o.rosa.id}, 'x.mp3', 'audio/mpeg') returning id`;
    const url = `/api/phone/agents/${o.agent}`;
    expect((await admin('GET', `${url}/lessons`)).body.calls).toMatchObject([{ id: c.id, user_name: 'Rosa', used: false }]);
    await admin('POST', `${url}/lessons`, { callIds: [c.id, c.id] });
    await s.services.phone.idle();
    const { lessons, calls } = (await admin('GET', `${url}/lessons`)).body;
    expect(calls[0].used).toBe(true);
    expect(lessons).toMatchObject([{ status: 'ready', transcript: 'Wilson Motor, this is Rosa. Hi, is the Civic still there?' }]);

    // the guide needs the AI of AI settings
    expect((await admin('POST', `${url}/guide`)).status).toBe(400);
    await admin('PUT', '/api/admin/ai', { provider: 'openai', model: 'gpt-x', apiKey: 'sk-settings' });
    const g = (await admin('POST', `${url}/guide`)).body;
    expect(g).toEqual({ guide: 'FLOW: say hello, ask about the car.', calls: 1 });
    expect(asked[0].text).toContain('this is Rosa');
    await admin('PATCH', url, { guide: g.guide });
    await admin('PUT', '/api/phone/agents-key', { apiKey: '' });
    expect((await admin('GET', '/api/phone/agents')).body.key).toBe('settings');
    await talks(o);
    expect(voice.key).toBe('sk-settings');
    expect(voice.of('session.update')[0].session.instructions).toContain('FLOW: say hello');

    openAi = () => Response.json({ error: { message: 'bad key' } }, { status: 401 });
    await s.sql`delete from phone_agent_lessons`;
    await admin('POST', `${url}/lessons`, { callIds: [c.id] });
    await s.services.phone.idle();
    expect((await admin('GET', `${url}/lessons`)).body.lessons).toMatchObject([{ status: 'failed', error: 'OpenAI did not accept the API key' }]);
  });

  it('gives the browser a one-time key, and saves nothing while trying out', async () => {
    const o = await office({ tell_prices: false });
    let body: any;
    openAi = (_u, init) => { body = JSON.parse(init.body); return Response.json({ value: 'ek_one_time', expires_at: 1, session: {} }); };
    const r = await admin('POST', `/api/phone/agents/${o.agent}/try`, { projectId: o.project });
    expect(r.body.secret).toBe('ek_one_time');
    expect(JSON.stringify(r.body)).not.toContain('sk-calls');
    expect(body.session.audio.input.format).toBeUndefined();
    const tool = (name: string, args: object) => admin('POST', `/api/phone/agents/${o.agent}/try/tool`, { projectId: o.project, name, args });
    const car = (await tool('look_up_car', { query: 'Honda' })).body.output;
    expect(car).toContain('2019 Honda Civic');
    expect(car).not.toContain('18,900');
    expect(body.session.instructions).toContain('- 2019 Honda Civic, 41,000 miles');
    expect(body.session.instructions).not.toContain('18,900');
    await tool('save_caller', { first_name: 'Ben' });
    expect((await admin('GET', `/api/leads?projectId=${o.project}`)).body.leads).toEqual([]);
  });
});

it('turns phone sound into the AI\'s format and back', () => {
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  // 0x7f and 0xff are both silence
  expect(linearToUlaw(ulawToLinear(all)).map((x) => (x === 0x7f ? 0xff : x))).toEqual(all.map((x) => (x === 0x7f ? 0xff : x)));
});

describe('an AI on the dealership\'s own computer', () => {
  const tone = (rate: number, hz: number, ms: number) => { const b = Buffer.alloc((rate * ms) / 500); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / rate)), i * 2); return b; };
  /** Stands in for the computer: takes connections like the real server does. */
  let box: WebSocketServer, ai: Ws | null, heard: any[], auth: string | undefined, path: string | undefined, full: boolean;
  beforeEach(async () => {
    heard = []; ai = null; full = false;
    box = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((ok) => box.once('listening', ok));
    box.on('connection', (ws, req) => {
      ai = ws; auth = req.headers.authorization; path = req.url;
      if (full) { ws.send(JSON.stringify({ type: 'error', error: { type: 'session_limit_reached', message: 'All 1 session slots are in use.' } })); return ws.close(); }
      ws.on('message', (d) => { const m = JSON.parse(String(d)); heard.push(m); if (m.type === 'session.update') ws.send(JSON.stringify({ type: 'session.updated' })); });
    });
    await s.close();
    pbx = new FakePbx();
    s = await setup({ pbx, voiceFetch: (async (url: any, init: any) => openAi(String(url?.url ?? url), init)) as typeof fetch });
  });
  afterEach(() => { for (const c of box.clients) c.terminate(); box.close(); });
  const of = (type: string) => heard.filter((m) => m.type === type), say = (m: object) => ai!.send(JSON.stringify(m));
  const address = () => `127.0.0.1:${(box.address() as { port: number }).port}`;
  async function own() {
    const o = await office({ model: 'local' });
    await admin('PUT', '/api/phone/agents-key', { apiKey: '' });
    return o;
  }

  it('takes a call without OpenAI, with the sound that computer knows', async () => {
    const o = await own();
    const before = (await admin('GET', '/api/phone/agents')).body;
    expect(before).toMatchObject({ key: null, local: null, agents: [{ model: 'local', voice: 'aiden' }] });
    expect(before.agents[0].problems).toContain('Enter the address of the computer that runs the AI.');
    expect((await admin('PUT', '/api/phone/agents-local', { address: address(), key: 'the-key' })).status).toBe(200);
    const after = (await admin('GET', '/api/phone/agents')).body;
    expect(after.local).toEqual({ address: `ws://${address()}`, hasKey: true });
    expect(JSON.stringify(after)).not.toContain('the-key');

    const id = await comesIn(o);
    await until(() => pbx.line && of('response.create').length);
    expect(auth).toBe('Bearer the-key');
    expect(path).toBe('/v1/realtime?model=local');
    const { session } = of('session.update')[0];
    expect(session.audio).toEqual({ input: { turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true } }, output: { voice: 'aiden' } });
    expect(session.tools.map((t: { name: string }) => t.name)).toContain('save_caller');

    const pcm = tone(8000, 440, 20), before2 = of('input_audio_buffer.append').length;
    pbx.line!.write(Buffer.concat([Buffer.from([0x10, pcm.length >> 8, pcm.length & 0xff]), pcm]));
    await until(() => of('input_audio_buffer.append').slice(before2).some((m) => Buffer.from(m.audio, 'base64').some((x) => x)));
    expect(Buffer.from(of('input_audio_buffer.append')[0].audio, 'base64')).toHaveLength(640);
    say({ type: 'response.created' });
    say({ type: 'response.output_item.added', item: { id: 'a', type: 'message' } });
    const bytes = pbx.lineBytes;
    say({ type: 'response.output_audio.delta', item_id: 'a', delta: tone(16000, 440, 200).toString('base64') });
    await until(() => pbx.lineBytes > bytes + 2000);
    say({ type: 'response.output_audio_transcript.done', item_id: 'a', transcript: 'Bye!' });
    say({ type: 'response.done', response: { status: 'completed', output: [{ type: 'message', id: 'a' }, { type: 'function_call', name: 'save_caller', call_id: '1', arguments: '{"first_name":"Ben","note":"Call back"}' }, { type: 'function_call', name: 'end_call', call_id: '2', arguments: '{}' }] } });
    await until(() => pbx.requests.some((r) => r.method === 'DELETE' && r.path === '/channels/in-1'));
    await over();
    expect(await call(o)).toMatchObject({ id, result: 'answered', ai: true, note: 'Call back', transcript: [{ who: 'agent', text: 'Bye!' }] });
  });

  it('sends the caller to people when the computer is off or already on a call', async () => {
    const o = await own();
    await admin('PUT', '/api/phone/agents-local', { address: address() });
    full = true;
    await comesIn(o);
    await until(async () => (await call(o)).told.includes('Rang Rosa'));
    expect((await call(o)).told[0]).toBe('Mia (AI) could not answer: The AI computer is already on as many calls as it can take');
    await over();
    await s.sql`delete from phone_calls`;
    await admin('PUT', '/api/phone/agents-local', { address: '127.0.0.1:1' });
    await comesIn(o);
    await until(async () => (await call(o)).told.includes('Rang Rosa'));
    expect((await call(o)).told[0]).toMatch(/could not answer: The AI computer cannot be reached/);
  });

  it('is tried out through the CRM, by one browser with a word that works once', async () => {
    const o = await own();
    await admin('PUT', '/api/phone/agents-local', { address: address() });
    await s.app.listen({ port: 0, host: '127.0.0.1' });
    const at = `ws://127.0.0.1:${(s.app.server.address() as { port: number }).port}`;
    const { line } = (await admin('POST', `/api/phone/agents/${o.agent}/try`, { projectId: o.project })).body;
    const told: any[] = [];
    let sound = 0;
    const browser = new WsClient(at + line);
    browser.on('message', (d: Buffer, binary) => { if (binary) sound += d.length; else told.push(JSON.parse(String(d))); });
    await until(() => told.some((m) => m.ready) && of('response.create').length && sound > 0);
    const again = new WsClient(at + line);
    await new Promise((ok) => again.once('error', ok));
    say({ type: 'response.created' });
    say({ type: 'response.output_item.added', item: { id: 'a', type: 'message' } });
    say({ type: 'response.output_audio_transcript.done', item_id: 'a', transcript: 'Hi, this is Mia.' });
    // refused because nothing can be answered: it does not wait for that answer forever
    say({ type: 'response.done', response: { status: 'completed', output: [{ type: 'function_call', name: 'save_caller', call_id: '1', arguments: '{"first_name":"Ben"}' }] } });
    await until(() => of('response.create').length === 2);
    say({ type: 'error', error: { type: 'function_call_output_pending', message: 'no' } });
    say({ type: 'response.done', response: { status: 'completed', output: [{ type: 'function_call', name: 'end_call', call_id: '2', arguments: '{}' }] } });
    await until(() => told.some((m) => m.over === 'hangup'));
    expect(told.find((m) => m.said).said).toEqual([{ who: 'agent', text: 'Hi, this is Mia.' }]);
    expect((await admin('GET', `/api/leads?projectId=${o.project}`)).body.leads).toEqual([]);
  });

  it('says whether the computer is ready, and never sends the key to another address', async () => {
    await own();
    await admin('PUT', '/api/phone/agents-local', { address: 'my-pc.tail1.ts.net', key: 'the-key' });
    let to = '', sent: any;
    openAi = (url, init) => { to = url; sent = init.headers; return Response.json({ size: 1, in_use: 0 }); };
    expect((await admin('GET', '/api/phone/agents-local/check')).body).toMatchObject({ calls: 1 });
    expect(to).toBe('http://my-pc.tail1.ts.net:8765/v1/pool');
    expect(sent.authorization).toBe('Bearer the-key');
    openAi = () => new Response('', { status: 401 });
    expect((await admin('GET', '/api/phone/agents-local/check')).body.error).toMatch(/key is not right/);
    openAi = () => new Response('', { status: 502 });
    expect((await admin('GET', '/api/phone/agents-local/check')).body.error).toMatch(/not ready/);
    await admin('PUT', '/api/phone/agents-local', { address: 'other-pc' });
    expect((await admin('GET', '/api/phone/agents')).body.local).toEqual({ address: 'ws://other-pc:8765', hasKey: false });
    // back to OpenAI, with one of its voices
    const [a] = (await admin('GET', '/api/phone/agents')).body.agents;
    expect((await admin('PATCH', `/api/phone/agents/${a.id}`, { model: 'gpt-live-1.2' })).body.agent.voice).toBe('marin');
  });

  it('only takes addresses that keep calls private', () => {
    expect(localAddress('100.101.102.103')).toBe('ws://100.101.102.103:8765');
    expect(localAddress('http://192.168.1.5:9000/v1/realtime')).toBe('ws://192.168.1.5:9000');
    expect(localAddress('https://ai.example.com')).toBe('wss://ai.example.com');
    for (const bad of ['8.8.8.8', 'ws://ai.example.com', 'ftp://x', 'a b', 'ws://me:pw@10.0.0.1']) expect(() => localAddress(bad)).toThrow();
  });

  it('changes the kind of sound without clicks between pieces', () => {
    const level = (b: Buffer) => loudness(linearToUlaw(b));
    const whole = tone(16000, 1000, 400), one = new Resampler().down(whole), r = new Resampler();
    const parts = Buffer.concat([0, 1, 2, 3].map((i) => r.down(whole.subarray(i * 3200, (i + 1) * 3200))));
    expect(parts.equals(one)).toBe(true);
    expect(one).toHaveLength(whole.length / 2);
    expect(level(one) / level(whole)).toBeCloseTo(1, 1);
    // what a phone line cannot carry is taken out, instead of turning into another tone
    expect(level(new Resampler().down(tone(16000, 6000, 400)))).toBeLessThan(level(whole) / 50);
    expect(level(new Resampler().up(tone(8000, 1000, 400))) / level(whole)).toBeCloseTo(1, 1);
  });
});
