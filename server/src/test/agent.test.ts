import { mkdir, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linearToUlaw, ulawToLinear } from '../modules/phone/agent-line.js';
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

async function office(agent: object = { mode: 'always' }) {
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
  await until(() => voice.of('response.create').length);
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
    expect(c.transcript.map((x: { who: string }) => x.who)).toEqual(['agent', 'caller', 'agent', 'agent']);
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
    await tool('save_caller', { first_name: 'Ben' });
    expect((await admin('GET', `/api/leads?projectId=${o.project}`)).body.leads).toEqual([]);
  });
});

it('turns phone sound into the AI\'s format and back', () => {
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  // 0x7f and 0xff are both silence
  expect(linearToUlaw(ulawToLinear(all)).map((x) => (x === 0x7f ? 0xff : x))).toEqual(all.map((x) => (x === 0x7f ? 0xff : x)));
});
