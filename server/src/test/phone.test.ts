import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readdir, rm } from 'node:fs/promises';
import sharp from 'sharp';
import { config, setup } from './helpers.js';
import { decide, isOpen } from '../modules/phone/service.js';
import { parsePhone, identityOf } from '../modules/phone/accounts.js';
import { twilioSignature, voiceToken } from '../modules/phone/twilio.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); await rm(`${config.uploadDir}/phone`, { recursive: true, force: true }); });

const OURS = '+15125550100', CHASE = '+15125550142';
const hooks = '/api/phone/hooks/';

/** A webhook from Twilio, signed like Twilio signs them. */
async function hook(url: string, params: Record<string, string>, token = s.twilio.token) {
  const p = { AccountSid: s.twilio.sid, ...params };
  const r = await s.app.inject({ method: 'POST', url, payload: new URLSearchParams(p).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(token, config.publicUrl + url, p) } });
  return { status: r.statusCode, xml: r.body };
}
/** Follows <Redirect>, like Twilio does when the sounds before it are over. */
const next = (xml: string) => /<Redirect[^>]*>([^<]+)<\/Redirect>/.exec(xml)![1].replace(/&#38;/g, '&').replace(config.publicUrl, '');

async function person(name: string, projectId: string) {
  const email = `${name.toLowerCase()}@test.com`;
  const r = await s.call(s.adminAuth, 'POST', '/api/users', { email, name, password: 'user-password-1', role: 'user', projectIds: [projectId] });
  return { id: r.body.user.id as string, auth: await s.login(email, 'user-password-1') };
}
/** A project with a Twilio number that Jacob and Rosa have. */
async function office() {
  const project = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Wilson', dealership: 'Wilson Motor Co', address: '1 Main St' })).body.project.id as string;
  const jacob = await person('Jacob', project), rosa = await person('Rosa', project);
  const c = await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'twilio', label: 'Twilio', accountSid: s.twilio.sid, authToken: s.twilio.token });
  expect(c.status).toBe(200);
  const sid = s.twilio.addNumber(OURS, { voice_url: 'https://old-app.example/voice', sms_url: 'https://old-app.example/sms', voice_application_sid: 'APold' });
  const n = await s.call(s.adminAuth, 'POST', `/api/phone/connections/${c.body.connection.id}/numbers`, { from: 'twilio', sid, projectId: project, label: 'Main line', userIds: [jacob.id, rosa.id] });
  expect(n.status).toBe(200);
  return { project, jacob, rosa, connection: c.body.connection.id as string, number: n.body.number.id as string, sid };
}
type Office = Awaited<ReturnType<typeof office>>;
const threads = async (o: Office, q = '') => (await s.call(o.jacob.auth, 'GET', `/api/phone/threads?projectId=${o.project}${q}`)).body.threads as any[];
const talk = async (o: Office, i = 0) => (await s.call(o.jacob.auth, 'GET', `/api/phone/threads/${(await threads(o))[i].id}`)).body;
const lead = async (o: Office) => (await s.call(s.adminAuth, 'POST', '/api/leads', { projectId: o.project, channel: 'call', first_name: 'Chase', last_name: 'Wallace', phone: '(512) 555-0142' }));

/** Jacob calls Chase: up to the moment Chase's phone rings. */
async function callChase(o: Office) {
  const r = await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: o.number, phone: '512 555 0142' });
  expect(r.status).toBe(200);
  const id = r.body.call.id as string;
  const join = await hook(`${hooks}voice/browser`, { From: `client:${identityOf(o.jacob.id)}`, CallSid: 'CAjacob', callId: id });
  expect(join.xml).toContain(`>${id}</Conference>`);
  await hook(`${hooks}voice/room?call=${id}`, { StatusCallbackEvent: 'participant-join', CallSid: 'CAjacob', ConferenceSid: 'CF1' });
  const leg = s.twilio.last('/Participants.json')!;
  const sid = (await s.sql`select customer_sid from phone_calls where id = ${id}`)[0].customer_sid as string;
  const phone = (status: string) => hook(`${hooks}voice/customer?call=${id}`, { CallStatus: status, CallSid: sid });
  await phone('ringing');
  return { id, leg, sid, phone, pass: r.body.connect.token as string };
}
const back = (id: string, seconds: number) => s.sql`update phone_calls set answered_at = answered_at - make_interval(secs => ${seconds}) where id = ${id}`;

describe('phone basics', () => {
  it('reads phone numbers typed any way', () => {
    expect(parsePhone('(512) 555-0142')).toBe(CHASE);
    expect(parsePhone('+1 512 555 0142')).toBe(CHASE);
    expect(parsePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(parsePhone('+49 30 1234 567')).toBe('+49301234567');
    expect(parsePhone('555-0142')).toBeNull();
    expect(parsePhone('anonymous')).toBeNull();
  });

  it('works out what happened with a call', () => {
    const c = { direction: 'out' as const, answered: true, seconds: 60, machine: 'human' as string | null, endedBy: 'them' as const, voicemail: false, detects: true };
    expect(decide(c)).toBe('person');
    expect(decide({ ...c, answered: false })).toBe('no_answer');
    expect(decide({ ...c, machine: 'machine_end_beep' })).toBe('voicemail');
    expect(decide({ ...c, machine: 'machine_end_other' })).toBe('robot');
    expect(decide({ ...c, seconds: 4 })).toBe('hangup');
    // we ended it ourselves, so they did not hang up on us
    expect(decide({ ...c, seconds: 4, endedBy: 'us' })).toBe('person');
    // still no verdict after a minute: a long recorded greeting
    expect(decide({ ...c, machine: null })).toBe('voicemail');
    expect(decide({ ...c, machine: null, detects: false })).toBe('person');
    expect(decide({ ...c, direction: 'in' })).toBe('answered');
    expect(decide({ ...c, direction: 'in', answered: false })).toBe('missed');
    expect(decide({ ...c, direction: 'in', answered: false, voicemail: true })).toBe('left_voicemail');
  });

  it('knows when the dealership is open, in its own time zone', () => {
    const hours = Array.from({ length: 7 }, (_, i) => ({ on: i !== 6, from: '09:00', to: '18:00' }));
    expect(isOpen(null, 'America/Chicago')).toBe(true);
    expect(isOpen(hours, 'America/Chicago', new Date('2026-12-23T15:00:00Z'))).toBe(true); // Wednesday 9:00
    expect(isOpen(hours, 'America/Chicago', new Date('2026-12-23T14:59:00Z'))).toBe(false);
    expect(isOpen(hours, 'America/Los_Angeles', new Date('2026-12-23T15:00:00Z'))).toBe(false);
    expect(isOpen(hours, 'America/Chicago', new Date('2026-12-27T18:00:00Z'))).toBe(false); // Sunday
  });

  it('signs webhooks the way Twilio documents', () => {
    // the example from Twilio's security page
    expect(twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', { CallSid: 'CA1234567890ABCDE', Caller: '+14158675309', Digits: '1234', From: '+14158675309', To: '+18005551212' }))
      .toBe('RSOYDt4T1cUTdK1PDd93/VVr8B8=');
    const [head, body] = voiceToken({ accountSid: 'AC1', keySid: 'SK1', keySecret: 'x', appSid: 'AP1', identity: 'u_1', now: 0 }).split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    expect(head).toEqual({ typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' });
    expect(body).toMatchObject({ iss: 'SK1', sub: 'AC1', exp: 14400, grants: { identity: 'u_1', voice: { outgoing: { application_sid: 'AP1' } } } });
  });
});

describe('phone connections and numbers', () => {
  it('connects Twilio, brings a number in, and puts everything back when it leaves', async () => {
    const wrong = await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'twilio', accountSid: s.twilio.sid, authToken: 'not-the-right-token-123' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toContain('did not accept');
    const o = await office();
    expect(s.twilio.numbers[o.sid]).toMatchObject({ voice_url: `${config.publicUrl}${hooks}voice/in`, sms_url: `${config.publicUrl}${hooks}text/in`, voice_application_sid: '' });
    const all = await s.call(s.adminAuth, 'GET', '/api/phone/connections');
    expect(JSON.stringify(all.body)).not.toContain(s.twilio.token);
    expect(all.body.numbers[0]).toMatchObject({ phone: OURS, label: 'Main line', time_zone: 'America/Chicago', users: expect.arrayContaining([o.jacob.id, o.rosa.id]) });
    const stored = await s.sql`select auth_token_enc, api_key_secret_enc from phone_connections`;
    expect(JSON.stringify(stored)).not.toMatch(/twilio-auth-token|key-secret/);
    expect((await s.call(s.adminAuth, 'GET', `/api/phone/connections/${o.connection}/numbers`)).body.numbers[0]).toMatchObject({ phone: OURS, inCrm: true });

    expect((await s.call(s.adminAuth, 'DELETE', `/api/phone/connections/${o.connection}`)).status).toBe(200);
    expect(s.twilio.numbers[o.sid]).toMatchObject({ voice_url: 'https://old-app.example/voice', sms_url: 'https://old-app.example/sms', voice_application_sid: 'APold' });
    expect((await s.call(s.adminAuth, 'GET', '/api/phone/connections')).body).toMatchObject({ connections: [], numbers: [] });
  });

  it('shows where a number is used today, buys and gives up numbers', async () => {
    const o = await office();
    s.twilio.addNumber('+15125550121', { voice_url: 'https://old-app.example/voice' });
    const list = (await s.call(s.adminAuth, 'GET', `/api/phone/connections/${o.connection}/numbers`)).body.numbers;
    expect(list.find((n: any) => n.phone === '+15125550121')).toMatchObject({ inCrm: false, usedBy: 'old-app.example' });
    const found = await s.call(s.adminAuth, 'GET', `/api/phone/connections/${o.connection}/search?area=614`);
    expect(found.body).toEqual({ price: { amount: '1.15', currency: 'USD' }, numbers: [{ phone: '+16145550163', city: 'Columbus, OH' }] });
    const b = await s.call(s.adminAuth, 'POST', `/api/phone/connections/${o.connection}/numbers`, { from: 'buy', phone: '+16145550163', projectId: o.project, label: 'Ohio line', userIds: [] });
    expect(b.body.number).toMatchObject({ phone: '+16145550163', label: 'Ohio line' });
    expect((await s.call(s.adminAuth, 'DELETE', `/api/phone/numbers/${b.body.number.id}?release=1`)).status).toBe(200);
    expect(Object.values(s.twilio.numbers).map((n: any) => n.phone_number)).not.toContain('+16145550163');
  });

  it('keeps connections to admins of the workspace, and SIP passwords to the people who have the number', async () => {
    const o = await office();
    expect((await s.call(o.jacob.auth, 'GET', '/api/phone/connections')).status).toBe(403);
    const c = await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'sip', label: 'Other provider', server: 'wss://sip.provider.example/ws', domain: 'sip.provider.example' });
    expect((await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'sip', server: 'udp://x', domain: 'x' })).status).toBe(400);
    const n = await s.call(s.adminAuth, 'POST', `/api/phone/connections/${c.body.connection.id}/numbers`, { from: 'sip', phone: '(305) 555-0150', label: 'Florida', username: '1001', password: 'sip-pass', projectId: o.project, userIds: [o.jacob.id] });
    expect(n.status).toBe(200);
    expect(JSON.stringify(n.body)).not.toContain('sip-pass');
    expect((await s.call(o.jacob.auth, 'GET', '/api/phone/me')).body.sip).toEqual([{ numberId: n.body.number.id, server: 'wss://sip.provider.example/ws', domain: 'sip.provider.example', username: '1001', password: 'sip-pass' }]);
    expect((await s.call(o.rosa.auth, 'GET', '/api/phone/me')).body.sip).toEqual([]);
    expect((await s.call(o.rosa.auth, 'POST', '/api/phone/calls', { numberId: n.body.number.id, phone: CHASE })).status).toBe(403);
    const w = await s.call(s.adminAuth, 'POST', '/api/workspaces', { name: 'Second' });
    await s.call(s.adminAuth, 'POST', `/api/workspaces/${w.body.workspace.id}/open`);
    expect((await s.call(s.adminAuth, 'GET', '/api/phone/connections')).body).toMatchObject({ connections: [], numbers: [] });
    expect((await s.call(s.adminAuth, 'DELETE', `/api/phone/connections/${o.connection}`)).status).toBe(404);
  });
});

describe('calling a customer', () => {
  it('rings the customer once the browser is on, records, plays the notice, and logs it on the lead', async () => {
    const o = await office();
    const l = await lead(o);
    const c = await callChase(o);
    expect(c.leg.params).toMatchObject({ From: OURS, To: CHASE, EarlyMedia: 'true', MachineDetection: 'DetectMessageEnd', StatusCallbackEvent: ['ringing', 'answered', 'completed'] });
    expect(c.leg.path).toBe('/Conferences/CF1/Participants.json');
    await c.phone('in-progress');
    expect(s.twilio.last(`/Calls/${c.sid}/Recordings.json`)!.params).toMatchObject({ RecordingChannels: 'dual' });
    const announce = s.twilio.last(`/Participants/${c.sid}.json`)!.params.AnnounceUrl as string;
    expect((await hook(announce.replace(config.publicUrl, ''), {})).xml).toContain('This call may be recorded.');
    await hook(`${hooks}voice/machine?call=${c.id}`, { AnsweredBy: 'human' });
    await back(c.id, 90);
    await hook(`${hooks}voice/room?call=${c.id}`, { StatusCallbackEvent: 'participant-leave', CallSid: c.sid, ConferenceSid: 'CF1' });
    await c.phone('completed');
    await hook(`${hooks}voice/recording?call=${c.id}`, { RecordingSid: `RE${'b'.repeat(32)}`, RecordingDuration: '90' });
    await s.services.phone.idle();
    const { thread, calls } = await talk(o);
    expect(thread).toMatchObject({ name: 'Chase Wallace', lead_id: l.body.lead.id, state: 'Texas', call_back: false });
    expect(calls[0]).toMatchObject({ status: 'ended', result: 'person', user_name: 'Jacob', number_label: 'Main line', has_recording: true, recording_seconds: 90 });
    expect(calls[0].seconds).toBeGreaterThanOrEqual(90);
    expect(calls[0].steps.map((x: any) => x.t)).toEqual(['Their phone is ringing', 'Picked up', 'Recording notice played', 'A person answered', 'They hung up']);
    const d = await s.call(o.jacob.auth, 'GET', `/api/leads/${l.body.lead.id}`);
    expect(d.body.timeline.at(-1)).toMatchObject({ kind: 'call', body: { direction: 'out', result: 'person' } });

    const url = `/api/phone/calls/${c.id}/recording`;
    const part = await s.app.inject({ method: 'GET', url, headers: { ...o.rosa.auth, range: 'bytes=4-8' } });
    expect([part.statusCode, part.body, part.headers['content-range']]).toEqual([206, 'bytes', 'bytes 4-8/26']);
    expect((await s.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it('closes the call and our side when nobody answers', async () => {
    const o = await office();
    const c = await callChase(o);
    await c.phone('no-answer');
    expect(s.twilio.last('/Conferences/CF1.json')!.params).toEqual({ Status: 'completed' });
    expect((await talk(o)).calls[0]).toMatchObject({ status: 'ended', result: 'no_answer', seconds: 0 });
  });

  it('stops the customer\'s phone when we hang up first, even in the second Twilio is placing the call', async () => {
    const o = await office();
    const c = await callChase(o);
    expect((await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${c.id}/hangup`)).status).toBe(403);
    expect((await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hangup`)).status).toBe(200);
    expect(s.twilio.last(`/Calls/${c.sid}.json`)!.params).toEqual({ Status: 'completed' });
    await c.phone('canceled');
    expect((await talk(o)).calls[0]).toMatchObject({ result: 'no_answer', steps: expect.arrayContaining([expect.objectContaining({ t: 'Hung up before anyone answered' })]) });

    const r = await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: o.number, phone: CHASE });
    const id = r.body.call.id;
    await hook(`${hooks}voice/browser`, { From: `client:${identityOf(o.jacob.id)}`, CallSid: 'CAtwo', callId: id });
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${id}/hangup`);
    const before = s.twilio.requests.length;
    await hook(`${hooks}voice/room?call=${id}`, { StatusCallbackEvent: 'participant-join', CallSid: 'CAtwo', ConferenceSid: 'CF2' });
    expect(s.twilio.requests.length).toBe(before);
  });

  it('says in plain words why Twilio refused', async () => {
    const o = await office();
    s.twilio.errors['/Participants.json'] = { status: 400, code: 21219 };
    await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: o.number, phone: CHASE }).then(async (r) => {
      await hook(`${hooks}voice/browser`, { From: `client:${identityOf(o.jacob.id)}`, CallSid: 'CAx', callId: r.body.call.id });
      await hook(`${hooks}voice/room?call=${r.body.call.id}`, { StatusCallbackEvent: 'participant-join', CallSid: 'CAx', ConferenceSid: 'CFx' });
    });
    const [c] = (await talk(o)).calls;
    expect(c).toMatchObject({ status: 'ended', result: 'no_answer' });
    expect(c.steps[0].t).toBe('A Twilio trial account can only call numbers verified in Twilio');
  });

  it('tells voicemail from a person, also when Twilio says so after the call, and keeps a correction', async () => {
    const o = await office();
    const c = await callChase(o);
    await c.phone('in-progress');
    await back(c.id, 3);
    await c.phone('completed');
    expect((await talk(o)).calls[0].result).toBe('hangup');
    await hook(`${hooks}voice/machine?call=${c.id}`, { AnsweredBy: 'machine_end_beep' });
    expect((await talk(o)).calls[0].result).toBe('voicemail');
    expect((await s.call(o.jacob.auth, 'PATCH', `/api/phone/calls/${c.id}`, { result: 'robot', note: 'Google call screening' })).body.call).toMatchObject({ result: 'robot', corrected: true, note: 'Google call screening' });
    await hook(`${hooks}voice/machine?call=${c.id}`, { AnsweredBy: 'human' });
    expect((await talk(o)).calls[0].result).toBe('robot');
    expect((await s.call(o.jacob.auth, 'PATCH', `/api/phone/calls/${c.id}`, { result: 'missed' })).status).toBe(400);
  });

  it('holds with the project\'s own sound, and types on the keypad', async () => {
    const o = await office();
    const c = await callChase(o);
    expect((await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: true })).status).toBe(400);
    await c.phone('in-progress');
    const at = `/Conferences/CF1/Participants/${c.sid}.json`;
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: true });
    expect(s.twilio.last(at)!.params).toEqual({ Hold: 'true' }); // Twilio's ready-made music
    await s.call(o.jacob.auth, 'PUT', `/api/projects/${o.project}/greetings/hold`, { mode: 'text', body: 'One moment <please> & thanks' });
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: true });
    const url = s.twilio.last(at)!.params.HoldUrl as string;
    expect((await hook(url.replace(config.publicUrl, ''), {})).xml).toContain('One moment &#60;please&#62; &#38; thanks</Say>');
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/hold`, { on: false });
    expect(s.twilio.last(at)!.params).toEqual({ Hold: 'false' });
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/keys`, { digits: '1#' });
    expect((await hook((s.twilio.last(at)!.params.AnnounceUrl as string).replace(config.publicUrl, ''), {})).xml).toContain('<Play digits="1#"/>');
  });
});

describe('a customer calls', () => {
  const ring = (from = CHASE, sid = 'CAchase') => hook(`${hooks}voice/in`, { To: OURS, From: from, CallSid: sid });

  it('greets, rings the lead\'s salesperson first and then everyone, and connects whoever answers', async () => {
    const o = await office();
    await lead(o);
    await s.sql`update leads set assigned_to = ${o.rosa.id}`;
    const hello = await ring();
    expect(hello.xml).toContain('Thanks for calling Wilson Motor Co.');
    expect(hello.xml).toContain('This call may be recorded.');
    const first = await hook(next(hello.xml), {});
    expect(first.xml).toContain('ring.wav');
    const { calls: [c] } = await talk(o);
    expect(c).toMatchObject({ status: 'ringing', direction: 'in', steps: [{ t: 'Rang Rosa' }] });
    expect((await s.call(o.jacob.auth, 'GET', '/api/phone/me')).body.ringing).toHaveLength(1);
    const second = await hook(next(first.xml), {});
    expect((await talk(o)).calls[0].steps[1].t).toMatch(/^Rang (Jacob and Rosa|Rosa and Jacob)$/);

    const a = await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${c.id}/answer`);
    expect(a.body).toMatchObject({ call: { user_name: 'Jacob' }, connect: { kind: 'twilio', token: expect.any(String) } });
    const late = await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${c.id}/answer`);
    expect([late.status, late.body.error]).toEqual([409, 'Someone else just answered this call']);
    // the caller keeps hearing ringing while the browser connects, instead of falling into voicemail
    expect((await hook(next(second.xml), {})).xml).toContain('ring.wav');
    expect((await hook(`${hooks}voice/browser`, { From: `client:${identityOf(o.rosa.id)}`, CallSid: 'CAr', callId: c.id })).xml).toContain('<Hangup/>');
    await hook(`${hooks}voice/browser`, { From: `client:${identityOf(o.jacob.id)}`, CallSid: 'CAj', callId: c.id });
    await hook(`${hooks}voice/room?call=${c.id}`, { StatusCallbackEvent: 'participant-join', CallSid: 'CAj', ConferenceSid: 'CF9' });
    expect(s.twilio.last('/Calls/CAchase.json')!.params.Twiml).toContain(`>${c.id}</Conference>`);
    expect((await talk(o)).calls[0]).toMatchObject({ status: 'active' });
    await hook(`${hooks}voice/ended`, { CallSid: 'CAchase', CallStatus: 'completed' });
    expect((await talk(o)).calls[0]).toMatchObject({ status: 'ended', result: 'answered' });
    expect((await s.call(o.jacob.auth, 'GET', `/api/phone/waiting?projectId=${o.project}`)).body.waiting).toBe(0);
  });

  it('takes a voicemail when nobody answers, and lists who to call back', async () => {
    const o = await office();
    await s.call(o.jacob.auth, 'PUT', '/api/phone/me', { ringMe: false });
    const r1 = await hook(next((await ring()).xml), {});
    expect((await talk(o)).calls[0].steps[0].t).toBe('Rang Rosa');
    const r2 = await hook(next(r1.xml), {});
    const vm = await hook(next(r2.xml), {});
    expect(vm.xml).toMatch(/You reached Wilson Motor Co\..*<Record /);
    await hook(`${hooks}voice/ended`, { CallSid: 'CAchase' });
    expect((await talk(o)).calls[0].result).toBe('missed');
    const id = (await talk(o)).calls[0].id;
    await hook(`${hooks}voice/recording?call=${id}`, { RecordingSid: `RE${'c'.repeat(32)}`, RecordingDuration: '24' });
    await s.services.phone.idle();
    expect((await talk(o)).calls[0]).toMatchObject({ result: 'left_voicemail', has_recording: true, recording_seconds: 24 });
    const [t] = await threads(o, '&view=call_back');
    expect(t).toMatchObject({ name: '(512) 555-0142', known: false, call_back: true, unread: 1 });
    await callChase(o);
    expect(await threads(o, '&view=call_back')).toHaveLength(0);
  });

  it('does not ring for muted people or while closed, and turns away calls to numbers without a project', async () => {
    const o = await office();
    await ring();
    const [t] = await threads(o);
    await s.call(o.jacob.auth, 'PUT', `/api/phone/threads/${t.id}/mute`, { until: 'forever' });
    expect((await threads(o, '&view=muted'))[0]).toMatchObject({ muted: true, muted_until: null });
    expect(next((await ring(CHASE, 'CA2')).xml)).toContain('voice/voicemail');
    await s.call(o.jacob.auth, 'PUT', `/api/phone/threads/${t.id}/mute`, { until: null });
    expect(next((await ring(CHASE, 'CA3')).xml)).toContain('voice/ring');
    await s.call(o.jacob.auth, 'PATCH', `/api/phone/numbers/${o.number}`, { hours: Array.from({ length: 7 }, () => ({ on: false, from: '09:00', to: '18:00' })) });
    expect(next((await ring('anonymous', 'CA4')).xml)).toContain('voice/voicemail');
    expect((await threads(o))[0].name).toBe('Hidden number');
    await s.sql`delete from projects where id = ${o.project}`;
    expect((await ring(CHASE, 'CA5')).xml).toContain('<Reject/>');
  });

  it('uses each project\'s own greetings and audio, only through signed links', async () => {
    const o = await office();
    const other = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Other', dealership: 'Other Cars', address: '2 Main St' })).body.project.id;
    const wav = Buffer.alloc(400); wav.write('RIFF', 0); wav.write('WAVE', 8);
    const send = (data: Buffer, kind = 'welcome') => s.app.inject({ method: 'POST', url: `/api/projects/${o.project}/greetings/${kind}/audio`, headers: { ...o.rosa.auth, 'content-type': 'multipart/form-data; boundary=x' },
      payload: Buffer.concat([Buffer.from('--x\r\ncontent-disposition: form-data; name="f"; filename="Hello.wav"\r\ncontent-type: audio/wav\r\n\r\n'), data, Buffer.from('\r\n--x--\r\n')]) });
    expect((await send(Buffer.from('<script>'.repeat(50)))).statusCode).toBe(400);
    expect((await send(wav)).statusCode).toBe(200);
    const g = (await s.call(o.jacob.auth, 'GET', `/api/projects/${o.project}/phone`)).body.greetings;
    expect(g[0]).toMatchObject({ kind: 'welcome', mode: 'file', file_name: 'Hello.wav' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${other}/phone`)).body.greetings[0]).toMatchObject({ mode: 'text', body: expect.stringContaining('Other Cars') });
    expect((await s.call(o.rosa.auth, 'PUT', `/api/projects/${other}/greetings/welcome`, { is_on: false })).status).toBe(403);
    const url = /<Play loop="1">([^<]+)</.exec((await ring()).xml)![1].replace(config.publicUrl, '');
    expect((await s.app.inject({ method: 'GET', url })).rawPayload.equals(wav)).toBe(true);
    expect((await s.app.inject({ method: 'GET', url: `${url.slice(0, -2)}xx` })).statusCode).toBe(404);
    await send(wav);
    expect(await readdir(`${config.uploadDir}/phone/${o.project}`)).toHaveLength(1);
  });

  it('believes only requests Twilio signed', async () => {
    const o = await office();
    expect((await hook(`${hooks}voice/in`, { To: OURS, From: CHASE, CallSid: 'CAx' }, 'someone-elses-token')).status).toBe(403);
    expect((await s.app.inject({ method: 'POST', url: `${hooks}text/in`, payload: { AccountSid: s.twilio.sid, From: CHASE, To: OURS, Body: 'hi', MessageSid: 'SM1' } })).statusCode).toBe(403);
    expect(await threads(o)).toHaveLength(0);
  });

  it('closes calls whose ending never reached us', async () => {
    const o = await office();
    await ring();
    await s.sql`update phone_calls set started_at = now() - interval '10 minutes'`;
    await s.services.phone.closeOld();
    expect((await talk(o)).calls[0]).toMatchObject({ status: 'ended', result: 'missed' });
  });
});

describe('texts', () => {
  const textIn = (body: string, sid: string, x = {}) => hook(`${hooks}text/in`, { To: OURS, From: CHASE, MessageSid: sid, Body: body, NumMedia: '0', ...x });

  it('shows a new text at once, only in tabs of people who may still see it', async () => {
    const o = await office();
    const tab = async (id: string) => {
      const got: string[] = [];
      s.services.phone.live.add((await s.services.core.getUser(id))!, { writeHead: () => {}, write: (x: string) => { got.push(x); return true; }, on: () => {}, end: () => {} } as any);
      return () => got.filter((x) => x.startsWith('event: text')).length;
    };
    const jacob = await tab(o.jacob.id), rosa = await tab(o.rosa.id), boss = await tab(s.admin.id);
    await textIn('Hi', 'SM-live-1');
    expect([jacob(), rosa(), boss()]).toEqual([1, 1, 0]); // the number is not the admin's
    await s.sql`update users set active = false where id = ${o.rosa.id}`;
    await textIn('Are you there?', 'SM-live-2');
    expect([jacob(), rosa()]).toEqual([2, 1]);
  });

  it('sends with pictures, follows delivery, and explains a failure', async () => {
    const o = await office();
    await lead(o);
    const t = (await s.call(o.jacob.auth, 'POST', '/api/phone/threads', { projectId: o.project, phone: '512-555-0142' })).body.id;
    const png = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#c00' } }).png().toBuffer();
    const up = (name: string, type: string, data: Buffer) => s.app.inject({ method: 'POST', url: `/api/projects/${o.project}/phone-files`, headers: { ...o.jacob.auth, 'content-type': 'multipart/form-data; boundary=x' },
      payload: Buffer.concat([Buffer.from(`--x\r\ncontent-disposition: form-data; name="f"; filename="${name}"\r\ncontent-type: ${type}\r\n\r\n`), data, Buffer.from('\r\n--x--\r\n')]) });
    expect((await up('contract.docx', 'application/msword', Buffer.from('x'))).json().error).toContain('cannot go in a text');
    const f = (await up('engine bay.png', 'image/png', png)).json().files[0];
    expect(f).toMatchObject({ name: 'engine bay.jpg', mime: 'image/jpeg' });
    const r = await s.call(o.jacob.auth, 'POST', `/api/phone/threads/${t}/texts`, { numberId: o.number, body: 'Here is the engine bay 👍', fileIds: [f.id] });
    expect(r.body).toEqual({ error: null });
    const m = s.twilio.last('/Messages.json')!.params;
    expect(m).toMatchObject({ From: OURS, To: CHASE, Body: 'Here is the engine bay 👍' });
    const pic = await s.app.inject({ method: 'GET', url: (m.MediaUrl as string).replace(config.publicUrl, '') });
    expect([pic.statusCode, pic.headers['content-type'], (await sharp(pic.rawPayload).metadata()).width]).toEqual([200, 'image/jpeg', 1600]);
    const sid = (await s.sql`select provider_sid from phone_texts`)[0].provider_sid;
    await hook(`${hooks}text/status`, { MessageSid: sid, MessageStatus: 'delivered' });
    await hook(`${hooks}text/status`, { MessageSid: sid, MessageStatus: 'sent' });
    expect((await talk(o)).texts[0]).toMatchObject({ status: 'delivered', user_name: 'Jacob', files: [{ name: 'engine bay.jpg', ready: true }] });

    s.twilio.errors['/Messages.json'] = { status: 400, code: 21610 };
    const no = await s.call(o.jacob.auth, 'POST', `/api/phone/threads/${t}/texts`, { numberId: o.number, body: 'Hello?' });
    expect(no.body.error).toBe('They texted STOP, so texts to them are blocked');
    expect((await talk(o)).thread.opted_out).toBe(true);
  });

  it('receives texts and pictures once, on the lead and in the list', async () => {
    const o = await office();
    const l = await lead(o);
    const x = { NumMedia: '1', MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/${s.twilio.sid}/Messages/SM7/Media/ME7`, MediaContentType0: 'image/jpeg' };
    await textIn('Is it still available?', 'SM7', x);
    await textIn('Is it still available?', 'SM7', x);
    await s.services.phone.idle();
    const { thread, texts } = await talk(o);
    expect(thread).toMatchObject({ name: 'Chase Wallace', unread: 1 });
    expect(texts).toHaveLength(1);
    const pic = await s.app.inject({ method: 'GET', url: `/api/phone/files/${texts[0].files[0].id}`, headers: o.rosa.auth });
    expect([pic.statusCode, pic.body]).toEqual([200, 'jpeg bytes']);
    expect((await s.call(o.jacob.auth, 'GET', `/api/leads/${l.body.lead.id}`)).body.timeline.at(-1)).toMatchObject({ kind: 'text_in', body: { text: 'Is it still available?' } });
    expect((await threads(o, '&q=chase%20w'))).toHaveLength(1);
    expect((await threads(o, '&q=nobody'))).toHaveLength(0);
    await s.call(o.jacob.auth, 'POST', `/api/phone/threads/${thread.id}/read`);
    expect((await threads(o, '&view=unread'))).toHaveLength(0);
    await textIn('STOP', 'SM8');
    expect((await talk(o)).thread.opted_out).toBe(true);
  });

  it('picks up texts sent from another app or missed here, without copies', async () => {
    const o = await office();
    await textIn('First', 'SMa');
    const now = new Date().toUTCString();
    s.twilio.messages = [
      { sid: 'SMa', direction: 'inbound', from: CHASE, to: OURS, body: 'First', date_sent: now, num_media: '0' },
      { sid: 'SMb', direction: 'outbound-api', from: OURS, to: CHASE, body: 'From the other app', status: 'delivered', date_sent: now, num_media: '0' },
      { sid: 'SMc', direction: 'inbound', from: CHASE, to: OURS, body: 'Missed one', date_sent: now, num_media: '1' },
      { sid: 'SMd', direction: 'inbound', from: CHASE, to: '+19995550000', body: 'Not our number', date_sent: now, num_media: '0' },
    ];
    await s.services.phone.tick();
    await s.services.phone.tick();
    await s.services.phone.idle();
    const { texts } = await talk(o);
    expect(texts.map((t: any) => t.body).sort()).toEqual(['First', 'From the other app', 'Missed one']);
    expect(texts.find((t: any) => t.body === 'Missed one').files[0]).toMatchObject({ mime: 'image/jpeg', ready: true });
  });

  it('keeps conversations inside the project', async () => {
    const o = await office();
    await textIn('Hi', 'SM1');
    const other = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Other', address: 'x' })).body.project.id;
    const eve = await person('Eve', other);
    const [t] = await threads(o);
    for (const [m, u, b] of [['GET', `/api/phone/threads/${t.id}`], ['GET', `/api/phone/threads?projectId=${o.project}`], ['POST', `/api/phone/threads/${t.id}/texts`, { numberId: o.number, body: 'x' }], ['GET', `/api/projects/${o.project}/phone`]] as [string, string, unknown?][]) {
      expect((await s.call(eve.auth, m, u, b)).status).toBe(403);
    }
  });
});

describe('calls on SIP', () => {
  it('logs what the browser reports, and keeps its recording', async () => {
    const o = await office();
    await lead(o);
    await s.sql`update leads set assigned_to = ${o.jacob.id}`;
    const c = await s.call(s.adminAuth, 'POST', '/api/phone/connections', { kind: 'sip', server: 'wss://sip.provider.example', domain: 'sip.provider.example' });
    const n = (await s.call(s.adminAuth, 'POST', `/api/phone/connections/${c.body.connection.id}/numbers`, { from: 'sip', phone: '3055550150', username: 'a', password: 'b', projectId: o.project, userIds: [o.jacob.id, o.rosa.id] })).body.number.id;
    const inc = (who: { auth: { cookie: string } }) => s.call(who.auth, 'POST', '/api/phone/sip/incoming', { numberId: n, from: CHASE, key: 'call-1@x' });
    const a = await inc(o.jacob), b = await inc(o.rosa);
    expect(a.body.call.id).toBe(b.body.call.id);
    expect([a.body.wait, b.body.wait]).toEqual([0, 15]);
    const id = a.body.call.id;
    expect((await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${id}/answer`)).body.connect).toMatchObject({ kind: 'sip', record: true });
    await s.call(o.rosa.auth, 'POST', `/api/phone/calls/${id}/sip`, { event: 'ended' }); // her browser stopped ringing
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${id}/sip`, { event: 'answered' });
    for (const event of ['notice', 'hold', 'resume']) await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${id}/sip`, { event });
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${id}/sip`, { event: 'ended', by: 'them', reason: 'Not used once someone answered' });
    const rec = await s.app.inject({ method: 'POST', url: `/api/phone/calls/${id}/sip-recording?seconds=12`, headers: { ...o.jacob.auth, 'content-type': 'multipart/form-data; boundary=x' },
      payload: '--x\r\ncontent-disposition: form-data; name="f"; filename="call.webm"\r\ncontent-type: audio/webm;codecs=opus\r\n\r\nsound\r\n--x--\r\n' });
    expect(rec.statusCode).toBe(200);
    expect((await talk(o)).calls[0]).toMatchObject({ result: 'answered', user_name: 'Jacob', has_recording: true, recording_seconds: 12 });
    expect((await talk(o)).calls[0].steps.map((x: { t: string }) => x.t)).toEqual(['Rang Jacob and Rosa', 'Jacob answered', 'Recording notice played', 'Put on hold', 'Taken off hold', 'They hung up']);
    // a busy line is told once, not as "Nobody answered" too
    const out = (await s.call(o.jacob.auth, 'POST', '/api/phone/calls', { numberId: n, phone: '(512) 555-0177' })).body.call.id;
    await s.call(o.jacob.auth, 'POST', `/api/phone/calls/${out}/sip`, { event: 'ended', by: 'them', reason: 'The line was busy' });
    expect((await s.call(o.jacob.auth, 'GET', `/api/phone/calls/${out}`)).body.call).toMatchObject({ status: 'ended', result: 'no_answer', steps: [{ t: 'The line was busy' }] });
    const t = (await threads(o))[0].id;
    expect((await s.call(o.jacob.auth, 'POST', `/api/phone/threads/${t}/texts`, { numberId: n, body: 'x' })).body.error).toContain('texts only work with Twilio');
  });
});
