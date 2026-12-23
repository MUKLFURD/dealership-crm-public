import { mkdir, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountParts, dialed } from '../modules/phone/sip-calls.js';
import { FakePbx, setup } from './helpers.js';

let s: Awaited<ReturnType<typeof setup>>;
let pbx: FakePbx;
beforeEach(async () => { pbx = new FakePbx(); await rm(pbx.dir, { recursive: true, force: true }); for (const d of ['play', 'say', 'rec']) await mkdir(`${pbx.dir}/${d}`, { recursive: true }); s = await setup({ pbx }); });
afterEach(async () => { await s.close(); });

const CHASE = '+15125550142';
const ACCOUNT = { kind: 'sip', label: 'My provider', server: 'sip.provider.example', username: '5125550111', domain: 'sip.provider.example', login: 'acme-login', password: 'sip-pass' };

async function office() {
  const project = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Wilson', dealership: 'Wilson Motor Co' })).body.project.id as string;
  const person = async (name: string) => {
    const email = `${name.toLowerCase()}@test.com`, u = await s.services.core.createUser({ email, name, password: 'person-password-1', role: 'user', workspaceId: (await s.services.core.workspaces())[0].id });
    await s.services.core.addMember(project, u.id);
    return { id: u.id, auth: await s.login(email, 'person-password-1') };
  };
  const jacob = await person('Jacob'), rosa = await person('Rosa');
  const c = (await s.call(s.adminAuth, 'POST', '/api/phone/connections', ACCOUNT)).body.connection;
  const number = (await s.call(s.adminAuth, 'POST', `/api/phone/connections/${c.id}/numbers`, { from: 'sip', phone: '512 555 0111', label: 'Main line', projectId: project, userIds: [jacob.id, rosa.id] })).body.number.id as string;
  return { project, jacob, rosa, connection: c.id as string, account: `a${c.id.replace(/-/g, '')}`, number };
}
type Office = Awaited<ReturnType<typeof office>>;
const news = async (e: Record<string, unknown>) => { pbx.say(e); await s.services.phone.idle(); };
const enters = (id: string, args: string[], number = '') => news({ type: 'StasisStart', args, channel: { id, caller: { number } } });
const over = (id: string, cause = 16) => news({ type: 'ChannelDestroyed', cause, channel: { id } });
const calls = async (o: Office) => {
  const t = (await s.call(o.jacob.auth, 'GET', `/api/phone/threads?projectId=${o.project}`)).body.threads[0];
  return (await s.call(o.jacob.auth, 'GET', `/api/phone/threads/${t.id}`)).body.calls;
};
const told = (c: { steps: { t: string }[] }) => c.steps.map((x) => x.t);
/** Jacob calls Chase, and his browser has joined. */
async function callChase(o: Office) {
  const r = await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: o.number, phone: CHASE });
  const id = r.body.call.id as string, them = `cu-${id}`;
  await enters('browser-1', ['browser', r.body.connect.token]);
  await enters(them, ['customer', id]);
  return { id, them, connect: r.body.connect, dial: (dialstatus: string) => news({ type: 'Dial', dialstatus, peer: { id: them } }) };
}
const comesIn = (o: Office, to = 'sip:5125550111@203.0.113.1') => enters('in-1', ['in', `PJSIP/${o.account}`, '5125550111', to], '5125550142');

describe('SIP accounts', () => {
  it('takes the fields of MicroSIP, signs in with them, and never shows the password', async () => {
    const o = await office();
    const made = pbx.made(o.account);
    expect(made.auth).toMatchObject({ username: 'acme-login', password: 'sip-pass' });
    expect(made.registration).toMatchObject({ server_uri: 'sip:sip.provider.example', client_uri: 'sip:5125550111@sip.provider.example', contact_user: '5125550111', transport: 'udp' });
    const all = await s.call(s.adminAuth, 'GET', '/api/phone/connections');
    expect(JSON.stringify(all.body)).not.toContain('sip-pass');
    expect(all.body.connections[0]).toMatchObject({ status: { ok: true }, sip: { server: 'sip.provider.example', proxy: '', username: '5125550111', domain: 'sip.provider.example', login: 'acme-login', transport: 'udp', dialAs: '1' } });
    expect(JSON.stringify(await s.sql`select * from phone_connections`)).not.toContain('sip-pass');

    // a wrong password is saved and told; the next edit without a password keeps the last one
    pbx.accept = false;
    const url = `/api/phone/connections/${o.connection}`, { kind, label, password, ...sip } = ACCOUNT;
    expect((await s.call(s.adminAuth, 'PATCH', url, { sip: { ...sip, password: 'other' } })).body.connection.status).toEqual({ ok: false, text: 'The provider did not accept the username, login or password' });
    expect((await s.call(o.jacob.auth, 'GET', `/api/projects/${o.project}/phone`)).body.numbers[0]).toMatchObject({ down: true, mine: true });
    pbx.accept = true;
    expect((await s.call(s.adminAuth, 'PATCH', url, { sip: { ...sip, proxy: 'proxy.provider.example;hide', domain: '203.0.113.5', transport: 'tcp' } })).body.connection.status.ok).toBe(true);
    expect(pbx.made(o.account)).toMatchObject({ auth: { password: 'other' }, registration: { client_uri: 'sip:5125550111@203.0.113.5', outbound_proxy: 'sip:proxy.provider.example;transport=tcp;lr' } });

    for (const bad of [{ server: 'wss://sip.provider.example/ws' }, { username: 'me@there' }, { server: 'a b' }, { domain: '' }, { proxy: 'x"y' }]) expect((await s.call(s.adminAuth, 'POST', '/api/phone/connections', { ...ACCOUNT, ...bad })).status).toBe(400);
    expect((await s.call(o.jacob.auth, 'POST', '/api/phone/connections', ACCOUNT)).status).toBe(403);
    // MicroSIP only needs a username and a domain
    const least = (await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'sip', username: '1001', domain: '203.0.113.5' })).body.connection;
    expect(least).toMatchObject({ label: '203.0.113.5', status: { ok: true }, sip: { server: '203.0.113.5', domain: '203.0.113.5' } });
    await s.call(s.adminAuth, 'DELETE', url);
    expect(pbx.made(o.account)).toEqual({});
  });

  it('sends all accounts again when the phone system was restarted', async () => {
    const o = await office();
    pbx.objects.clear();
    pbx.start(pbx.listener);
    await s.services.phone.idle();
    expect(pbx.made(o.account).registration).toBeTruthy();
  });

  it('dials the way the provider wants it, and tells two numbers at one provider apart', async () => {
    const as = (sip_dial_as: '1' | '+1' | '10', p = CHASE, sip_prefix = '') => dialed(p, { sip_dial_as, sip_prefix });
    expect([as('1'), as('+1'), as('10'), as('1', CHASE, '9'), as('10', '+442071838750'), as('1', '+442071838750')]).toEqual(['15125550142', '+15125550142', '5125550142', '915125550142', '011442071838750', '442071838750']);
    const o = await office();
    const second = (await s.call(s.adminAuth, 'POST', `/api/phone/connections/${o.connection}/numbers`, { from: 'sip', phone: '512 555 0199', label: 'Second', projectId: o.project })).body.number.id;
    const { accounts } = s.services.phone;
    expect((await accounts.sipNumber(o.connection, ['15125550199', '5125550111']))!.id).toBe(second);
    expect((await accounts.sipNumber(o.connection, ['s', 'unknown']))!.id).toBe(o.number);
    const [c] = await accounts.sipConnections();
    expect(Object.fromEntries(accountParts({ ...c, sip_domain: 'x.example:5070', sip_login: '' }))).toMatchObject({ auth: { username: '5125550111' }, endpoint: { from_domain: 'x.example' } });
  });

  it('says so when there is no phone system on this server', async () => {
    const o = await office();
    pbx.up = false;
    const r = await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: o.number, phone: CHASE });
    expect([r.status, r.body.error]).toEqual([503, 'The CRM’s phone system is starting. Try again in a minute.']);
    expect((await s.call(o.jacob.auth, 'GET', `/api/phone/threads?projectId=${o.project}`)).body.threads).toEqual([]);
  });
});

describe('calling on SIP', () => {
  it('rings, records with the notice, holds, sends keys, and keeps the recording', async () => {
    const o = await office();
    const c = await callChase(o);
    expect(pbx.last('/channels/create').query).toMatchObject({ endpoint: `PJSIP/${o.account}/sip:15125550142@sip.provider.example`, channelId: c.them });
    expect(pbx.last(`/channels/${c.them}/dial`)).toBeTruthy();
    // the same word does not work twice
    await enters('browser-2', ['browser', c.connect.token]);
    expect(pbx.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/channels/browser-2' });
    await c.dial('RINGING');
    expect(pbx.last(`/bridges/br-${c.id}/play`).query.media).toContain('tone:ring');
    await c.dial('ANSWER');
    expect(pbx.last(`/bridges/br-${c.id}/play`).query.media).toMatch(/^sound:.*\/say\/[0-9a-f]{40}$/);
    await enters(`sn-${c.id}`, ['record', c.id]);
    expect(pbx.last(`/channels/sn-${c.id}/record`).query).toMatchObject({ name: `call-${c.id}`, format: 'wav' });
    await enters(`am-${c.id}`, ['amd', `am-${c.id}`, 'HUMAN', '']);
    expect((await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: true })).status).toBe(403);
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: true });
    const hold = `/channels/${c.them}/play`;
    expect(pbx.last(hold).query.media).toBe(`sound:${pbx.dir}/play/music`);
    // the music starts over until they are back
    const plays = () => pbx.requests.filter((r) => r.path === hold).length;
    await news({ type: 'PlaybackFinished', playback: { id: `hold-${c.id}` } });
    expect(plays()).toBe(2);
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: false });
    await news({ type: 'PlaybackFinished', playback: { id: `hold-${c.id}` } });
    expect(plays()).toBe(2);
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/keys`, { digits: '1#' });
    expect(pbx.last(`/channels/${c.them}/dtmf`).query.dtmf).toBe('1#');
    await s.sql`update phone_calls set answered_at = now() - interval '40 seconds'`;
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hangup`);
    expect(pbx.requests.at(-1)).toMatchObject({ method: 'DELETE', path: `/channels/${c.them}` });
    await news({ type: 'RecordingFinished', recording: { name: `call-${c.id}`, duration: 40 } });
    await over(c.them);
    await s.services.phone.idle();
    const [call] = await calls(o);
    expect(call).toMatchObject({ status: 'ended', result: 'person', user_name: 'Jacob', has_recording: true, recording_seconds: 40 });
    expect(told(call)).toEqual(['Their phone is ringing', 'Picked up', 'Recording notice played', 'A person answered', 'Put on hold', 'Taken off hold', 'Jacob hung up']);
    expect(pbx.requests.some((r) => r.method === 'DELETE' && r.path === '/channels/browser-1')).toBe(true);
    expect((await s.app.inject({ method: 'GET', url: `/api/phone/calls/${c.id}/recording`, headers: o.jacob.auth })).body).toBe('mp3 of the call');
  });

  it('tells why nobody picked up, once', async () => {
    const o = await office();
    const result = async (cause: number, rings = false) => { const c = await callChase(o); if (rings) await c.dial('RINGING'); await over(c.them, cause); const x = (await calls(o)).find((y: { id: string }) => y.id === c.id); return [x.result, ...told(x)]; };
    expect(await result(17)).toEqual(['no_answer', 'The line was busy']);
    expect(await result(1)).toEqual(['no_answer', 'The provider says this number does not exist']);
    expect(await result(21)).toEqual(['no_answer', 'The SIP provider refused the call']);
    expect(await result(21, true)).toEqual(['no_answer', 'Their phone is ringing', 'They declined the call']);
    expect(await result(19, true)).toEqual(['no_answer', 'Their phone is ringing', 'Nobody answered']);
  });

  it('ends the customer\'s side when our browser is gone, and closes calls that ended during a restart', async () => {
    const o = await office();
    const c = await callChase(o);
    await c.dial('ANSWER');
    await over('browser-1');
    expect(pbx.requests.at(-1)).toMatchObject({ method: 'DELETE', path: `/channels/${c.them}` });
    pbx.gone.add(c.them);
    pbx.start(pbx.listener);
    await s.services.phone.idle();
    expect((await calls(o))[0].status).toBe('ended');
  });
});

describe('being called on SIP', () => {
  it('greets, rings, and connects whoever answers first', async () => {
    const o = await office();
    await comesIn(o);
    expect(pbx.last('/channels/in-1/play').query.media.split(',')).toHaveLength(2);
    const [c] = await calls(o);
    expect(c).toMatchObject({ direction: 'in', status: 'ringing', number_label: 'Main line' });
    await news({ type: 'PlaybackFinished', playback: { id: `hello-${c.id}` } });
    expect((await s.call(o.rosa.auth, 'GET', '/api/phone/me')).body.ringing).toHaveLength(1);
    const a = await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${c.id}/answer`);
    expect((await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/answer`)).status).toBe(409);
    await enters('browser-3', ['browser', a.body.connect.token]);
    expect(pbx.last(`/bridges/br-${c.id}/addChannel`).query.channel).toBe('in-1');
    await over('in-1');
    const [done] = await calls(o);
    expect(done).toMatchObject({ result: 'answered', user_name: 'Rosa' });
    expect(told(done)).toEqual(['Rang Jacob and Rosa', 'Rosa answered', 'They hung up']);
  });

  it('takes a voicemail when someone declines, and ignores an empty one', async () => {
    const o = await office();
    const leave = async (recording: object) => {
      await comesIn(o);
      const c = (await calls(o)).find((x: { status: string }) => x.status === 'ringing');
      await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/voicemail`);
      expect(pbx.last('/channels/in-1/play').query.media).toMatch(/^sound:.*,sound:beep$/);
      await news({ type: 'PlaybackFinished', playback: { id: `voicemail-${c.id}` } });
      await enters(`vm-${c.id}`, ['message', c.id]);
      await news({ type: 'RecordingFinished', recording: { name: `voicemail-${c.id}`, ...recording } });
      await over('in-1');
      await s.sql`update phone_calls set customer_sid = customer_sid || id`; // the next caller comes on the same made-up channel
      return (await calls(o)).find((x: { id: string }) => x.id === c.id);
    };
    expect(await leave({ duration: 9, talking_duration: 0 })).toMatchObject({ result: 'missed', has_recording: false });
    expect(await leave({ duration: 14, talking_duration: 6 })).toMatchObject({ result: 'left_voicemail', has_recording: true, recording_seconds: 14 });
  });

  it('goes straight to voicemail for muted people, and turns away calls to a number without a project', async () => {
    const o = await office();
    const t = (await s.call(o.jacob.auth, 'POST', '/api/phone/threads', { projectId: o.project, phone: CHASE })).body.id;
    await s.call(o.jacob.auth, 'PUT', `/api/phone/threads/${t}/mute`, { until: 'forever' });
    await comesIn(o);
    expect(pbx.last('/channels/in-1/play').query.playbackId).toMatch(/^voicemail-/);
    await s.sql`update phone_numbers set project_id = null`;
    await enters('in-2', ['in', `PJSIP/${o.account}`, 's', ''], '5125550142');
    expect(pbx.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/channels/in-2' });
  });
});

it('lets only logged-in people of this site through to the phone system', async () => {
  await s.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = s.app.server.address() as { port: number };
  const { request } = await import('node:http');
  const ask = (headers: Record<string, string>) => new Promise((ok) => {
    const r = request({ port, path: '/api/phone/sip-ws', headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'x', 'sec-websocket-version': '13', ...headers } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('error', () => ok('cut off')); r.end();
  });
  const origin = 'http://localhost:3000';
  expect(await ask({ origin })).toBe(403);
  expect(await ask({ ...s.adminAuth, origin: 'https://evil.example' })).toBe(403);
  expect(await ask({ ...s.adminAuth })).toBe(403);
  // allowed: goes on to the phone system, where nobody listens in this test
  expect(await ask({ ...s.adminAuth, origin })).toBe('cut off');
});
