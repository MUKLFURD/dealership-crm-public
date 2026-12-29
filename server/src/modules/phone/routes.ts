import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { periodSchema } from '../../shared/period.js';
import { workspaceOf, type CoreService } from '../core/service.js';
import type { Connection, PhoneNumber } from './accounts.js';
import { GREETING_KINDS, ringTone } from './greetings.js';
import { IN_RESULTS, OUT_RESULTS, type PhoneService } from './service.js';
import { twiml, validSignature } from './twilio.js';

const phone = z.string().trim().min(3).max(40);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 09:00');
const timeZone = z.string().max(60).refine((z) => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; } }, 'Unknown time zone');
const newNumber = { projectId: z.uuid(), label: z.string().trim().max(60).default(''), userIds: z.array(z.uuid()).max(100).default([]) };
const greeting = z.object({ id: z.uuid(), kind: z.enum(GREETING_KINDS as [string, ...string[]]) });

const host = (what: string) => z.string().trim().transform((x) => x.replace(/^sips?:/i, '')).refine((x) => /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?(:\d{1,5})?$/.test(x), `${what}: type only the address, such as sip.provider.com or 203.0.113.5:5060`);
/** Without anything that means something else inside a SIP address. */
const sipUser = z.string().trim().max(200).regex(/^[^\s@:;<>"?,/]*$/, 'Type only the name, without @ and what comes after it');
/** A SIP account: the same fields as in MicroSIP, and the same ones are required. */
const sipAccount = {
  server: z.union([z.literal(''), host('SIP server')]).default(''), proxy: z.string().trim().max(300).regex(/^[\w.:;, -]*$/, 'SIP proxy: type only the address, such as proxy.provider.com').default(''),
  username: sipUser.min(1, 'Type the username'), domain: host('Domain'),
  // some providers have logins such as name@company
  login: z.string().trim().max(200).default(''), password: z.string().max(200).default(''),
  transport: z.enum(['udp', 'tcp', 'tls']).default('udp'), dialAs: z.enum(['1', '+1', '10']).default('1'), prefix: z.string().trim().max(10).regex(/^[0-9*#+]*$/, 'The dialing prefix can only have digits, * and #').default(''),
};
const numberView = (n: PhoneNumber) => ({
  id: n.id, connection_id: n.connection_id, project_id: n.project_id, phone: n.phone, label: n.label, kind: n.kind, users: n.users,
  record: n.record, notice: n.notice, ring_rule: n.ring_rule, ring_seconds: n.ring_seconds, hours: n.hours, time_zone: n.time_zone,
});

export function phoneRoutes(app: FastifyInstance, phones: PhoneService, core: CoreService, publicUrl: string) {
  const { accounts, greetings, live, sip } = phones;
  /** What an admin sees of a connection. Never the secrets. */
  const connectionView = (c: Connection) => ({
    id: c.id, kind: c.kind, label: c.label, account: c.account_sid ? `${c.account_sid.slice(0, 6)}…${c.account_sid.slice(-4)}` : null,
    sip: c.kind === 'sip' ? { server: c.sip_server, proxy: c.sip_proxy, username: c.sip_username, domain: c.sip_domain, login: c.sip_login, transport: c.sip_transport, dialAs: c.sip_dial_as, prefix: c.sip_prefix } : null,
    status: c.kind === 'sip' ? sip.status(c) : null,
  });

  app.get('/api/admin/metrics/phone', async (req) => {
    const admin = requireAdmin(req);
    const { days } = parse(z.object({ days: periodSchema.default('30') }), req.query);
    const ids = await core.projectIdsFor(admin);
    return { metrics: await phones.metrics(ids, days), users: await phones.metrics(ids, days, 'user') };
  });

  // ---- admin: connections and numbers ----
  app.get('/api/phone/connections', async (req) => {
    const admin = requireAdmin(req);
    const ws = workspaceOf(admin);
    return {
      connections: (await accounts.connections(ws)).map(connectionView), numbers: (await accounts.numbersInWorkspace(ws)).map(numberView),
      // projects null: an admin, who is in every project
      people: await Promise.all((await core.listUsers(ws, true)).filter((u) => u.active && !u.ai).map(async (u) => ({ id: u.id, name: u.name, projects: u.role === 'admin' ? null : await core.projectsOfUser(u.id) }))),
      // Twilio has to be able to reach the CRM
      reachable: publicUrl.startsWith('https://'),
    };
  });
  app.post('/api/phone/connections', async (req) => {
    const admin = requireAdmin(req);
    const b = parse(z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('twilio'), label: z.string().max(60).default(''), accountSid: z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, 'The Account SID starts with AC and has 34 characters'), authToken: z.string().trim().min(20, 'Copy the whole Auth Token').max(100) }),
      z.object({ kind: z.literal('sip'), label: z.string().max(60).default(''), ...sipAccount }),
    ]), req.body);
    const c = b.kind === 'twilio' ? await accounts.connectTwilio(admin, b) : await accounts.connectSip(admin, b);
    await core.audit(admin.id, 'phone.connect', c.label, { kind: c.kind });
    // saved even when the provider says no, so it can be corrected
    if (c.kind === 'sip') await sip.tryOut(c.id);
    return { connection: connectionView(c) };
  });
  app.patch('/api/phone/connections/:id', async (req) => {
    const admin = requireAdmin(req);
    const b = parse(z.object({ label: z.string().max(60).optional(), authToken: z.string().trim().min(20).max(100).optional(),
      // an empty password keeps the one saved
      sip: z.object(sipAccount).optional() }), req.body);
    const c = await accounts.updateConnection(admin, parse(idParam, req.params).id, b);
    if (b.sip) await sip.tryOut(c.id);
    return { connection: connectionView(c) };
  });
  app.delete('/api/phone/connections/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    await accounts.disconnect(admin, id);
    await sip.sync().catch(() => {}); // when the phone system is away, it gets the new list as soon as it is back
    await core.audit(admin.id, 'phone.disconnect', id);
    return { ok: true };
  });
  app.get('/api/phone/connections/:id/numbers', async (req) => ({ numbers: await accounts.twilioNumbers(requireAdmin(req), parse(idParam, req.params).id) }));
  app.get('/api/phone/connections/:id/search', async (req) =>
    accounts.searchToBuy(requireAdmin(req), parse(idParam, req.params).id, parse(z.object({ area: z.string().regex(/^[2-9]\d\d$/, 'Type a 3 digit area code') }), req.query).area));
  app.post('/api/phone/connections/:id/numbers', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.discriminatedUnion('from', [
      z.object({ from: z.literal('twilio'), sid: z.string().regex(/^PN[0-9a-fA-F]{32}$/), ...newNumber }),
      z.object({ from: z.literal('buy'), phone: z.string().regex(/^\+1\d{10}$/), ...newNumber }),
      z.object({ from: z.literal('sip'), phone, ...newNumber }),
    ]), req.body);
    const n = b.from === 'twilio' ? await accounts.importTwilio(admin, id, b) : b.from === 'buy' ? await accounts.buy(admin, id, b) : await accounts.addSip(admin, id, b);
    await core.audit(admin.id, b.from === 'buy' ? 'phone.buy' : 'phone.add_number', n.phone);
    return { number: numberView(n) };
  });
  app.put('/api/phone/numbers/:id/assign', async (req) => {
    const admin = requireAdmin(req);
    await accounts.assign(admin, parse(idParam, req.params).id, parse(z.object({ projectId: z.uuid().optional(), userIds: z.array(z.uuid()).max(100).optional() }), req.body));
    return { ok: true };
  });
  app.delete('/api/phone/numbers/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    const { release } = parse(z.object({ release: z.enum(['0', '1']).default('0') }), req.query);
    const n = await accounts.number(id);
    await accounts.removeNumber(admin, id, release === '1');
    await core.audit(admin.id, release === '1' ? 'phone.release' : 'phone.remove_number', n?.phone ?? id);
    return { ok: true };
  });

  // ---- a project's numbers and greetings ----
  app.get('/api/projects/:id/phone', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    const numbers = await accounts.numbersInProject(id);
    const people = new Map<string, string>();
    for (const u of numbers.flatMap((n) => n.users)) if (!people.has(u)) people.set(u, (await core.getUser(u))?.name ?? 'Someone');
    // SIP accounts that are not signed in, so their numbers do not work right now
    const down = new Set<string>();
    for (const n of numbers) if (n.kind === 'sip' && !sip.status(await accounts.connection(n.connection_id)).ok) down.add(n.id);
    return {
      numbers: numbers.map((n) => ({ ...numberView(n), down: down.has(n.id), mine: user.role === 'admin' || n.users.includes(user.id), rings_me: n.users.includes(user.id) })),
      people: [...people].map(([id, name]) => ({ id, name })), greetings: await greetings.list(id),
    };
  });
  app.patch('/api/phone/numbers/:id', async (req) => {
    const user = requireUser(req);
    await accounts.configure(user, parse(idParam, req.params).id, parse(z.object({
      label: z.string().trim().min(1, 'Give the number a name').max(60).optional(), record: z.boolean().optional(), notice: z.boolean().optional(),
      ring_rule: z.enum(['owner', 'all']).optional(), ring_seconds: z.number().int().min(10).max(60).optional(), time_zone: timeZone.optional(),
      hours: z.array(z.object({ on: z.boolean(), from: time, to: time }).refine((d) => !d.on || d.from < d.to, 'Closing time must be after opening time')).length(7).nullable().optional(),
    }), req.body));
    return { ok: true };
  });
  app.put('/api/projects/:id/greetings/:kind', async (req) => {
    const user = requireUser(req);
    const { id, kind } = parse(greeting, req.params);
    await core.assertProjectAccess(user, id);
    await greetings.save(id, kind as any, user.id, parse(z.object({ is_on: z.boolean().optional(), mode: z.enum(['file', 'text', 'music']).optional(), body: z.string().max(1000).optional() }), req.body));
    return { greetings: await greetings.list(id) };
  });
  app.post('/api/projects/:id/greetings/:kind/audio', async (req) => {
    const user = requireUser(req);
    const { id, kind } = parse(greeting, req.params);
    await core.assertProjectAccess(user, id);
    // 10 MB of phone-quality WAV is ten minutes
    const f = await req.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
    if (!f) throw badRequest('No audio was uploaded');
    await greetings.upload(id, kind as any, user.id, f.filename, await f.toBuffer());
    return { greetings: await greetings.list(id) };
  });
  app.get('/api/projects/:id/greetings/:kind/audio', async (req, reply) => {
    const user = requireUser(req);
    const { id, kind } = parse(greeting, req.params);
    await core.assertProjectAccess(user, id);
    return sound(req, reply, await greetings.audio(id, kind as any), 'audio/wav');
  });

  // ---- the person's own phone ----
  app.get('/api/phone/me', async (req) => {
    const user = requireUser(req);
    return { ringMe: await phones.ringMe(user.id), ringing: await phones.ringingFor(user) };
  });
  app.put('/api/phone/me', async (req) => {
    const user = requireUser(req);
    await phones.setRingMe(user.id, parse(z.object({ ringMe: z.boolean() }), req.body).ringMe);
    return { ok: true };
  });
  app.get('/api/phone/events', (req, reply) => {
    const user = requireUser(req);
    reply.hijack();
    live.add(user, reply.raw);
  });
  app.addHook('onReady', async () => sip.start());
  app.addHook('preClose', async () => { live.closeAll(); sip.stop(); });

  // ---- conversations ----
  app.get('/api/phone/waiting', async (req) => {
    const user = requireUser(req);
    return { waiting: await phones.waiting(user, parse(z.object({ projectId: z.uuid() }), req.query).projectId) };
  });
  app.get('/api/phone/threads', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ projectId: z.uuid(), view: z.enum(['all', 'call_back', 'voicemail', 'unread', 'muted']).optional(), q: z.string().max(100).optional(), numberId: z.uuid().optional() }), req.query);
    return { threads: await phones.threads(user, q.projectId, q) };
  });
  app.post('/api/phone/threads', async (req) => {
    const user = requireUser(req);
    const b = parse(z.object({ projectId: z.uuid(), phone }), req.body);
    return { id: (await phones.openThread(user, b.projectId, b.phone)).id };
  });
  app.get('/api/phone/threads/:id', async (req) => phones.conversation(requireUser(req), parse(idParam, req.params).id));
  app.post('/api/phone/threads/:id/read', async (req) => { await phones.markRead(requireUser(req), parse(idParam, req.params).id); return { ok: true }; });
  app.put('/api/phone/threads/:id/mute', async (req) => {
    const user = requireUser(req);
    const { until } = parse(z.object({ until: z.union([z.iso.datetime(), z.literal('forever'), z.null()]) }), req.body);
    await phones.mute(user, parse(idParam, req.params).id, until === null || until === 'forever' ? until : new Date(until));
    return { ok: true };
  });
  app.put('/api/phone/threads/:id/call-back', async (req) => {
    await phones.setCallBack(requireUser(req), parse(idParam, req.params).id, parse(z.object({ on: z.boolean() }), req.body).on);
    return { ok: true };
  });
  app.post('/api/phone/threads/:id/texts', async (req) => {
    const user = requireUser(req);
    return phones.sendText(user, parse(idParam, req.params).id, parse(z.object({ numberId: z.uuid(), body: z.string().max(1600, 'A text can have up to 1600 characters').default(''), fileIds: z.array(z.uuid()).max(10, 'A text can have up to 10 files').default([]) }), req.body));
  });
  app.post('/api/projects/:id/phone-files', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const files = [];
    for await (const part of req.files({ limits: { fileSize: 25 * 1024 * 1024, files: 10 } })) files.push(await phones.addFile(user, id, part.filename, part.mimetype, await part.toBuffer()));
    if (!files.length) throw badRequest('No files were uploaded');
    return { files };
  });
  app.get('/api/phone/files/:id', async (req, reply) => {
    const { f, data } = await phones.file(requireUser(req), parse(idParam, req.params).id);
    return sendFile(reply, f, data);
  });

  // ---- calls ----
  app.post('/api/phone/calls', async (req) => phones.startCall(requireUser(req), parse(z.object({ numberId: z.uuid(), phone }), req.body)));
  app.post('/api/phone/calls/:id/answer', async (req) => phones.answer(requireUser(req), parse(idParam, req.params).id));
  app.post('/api/phone/calls/:id/hangup', async (req) => { await phones.hangup(requireUser(req), parse(idParam, req.params).id); return { ok: true }; });
  app.post('/api/phone/calls/:id/voicemail', async (req) => { await phones.sendToVoicemail(requireUser(req), parse(idParam, req.params).id); return { ok: true }; });
  app.post('/api/phone/calls/:id/hold', async (req) => { await phones.hold(requireUser(req), parse(idParam, req.params).id, parse(z.object({ on: z.boolean() }), req.body).on); return { ok: true }; });
  app.post('/api/phone/calls/:id/keys', async (req) => { await phones.keys(requireUser(req), parse(idParam, req.params).id, parse(z.object({ digits: z.string().regex(/^[0-9*#]{1,20}$/) }), req.body).digits); return { ok: true }; });
  app.get('/api/phone/calls/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await phones.callForUser(requireUser(req), id);
    return { call: await phones.viewCall(id) };
  });
  app.patch('/api/phone/calls/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await phones.note(user, id, parse(z.object({ note: z.string().max(5000).optional(), result: z.enum([...new Set([...OUT_RESULTS, ...IN_RESULTS])] as [string, ...string[]]).optional() }), req.body) as any);
    return { call: await phones.viewCall(id) };
  });
  app.get('/api/phone/calls/:id/recording', async (req, reply) => {
    const r = await phones.recording(requireUser(req), parse(idParam, req.params).id);
    return sound(req, reply, r.data, r.mime);
  });

  // ---- Twilio calling us ----
  /** Everything below /hooks is checked: only Twilio knows the auth token the request is signed with. */
  const hook = (name: string, handler: (p: Record<string, string>, q: Record<string, string>) => Promise<string | void>) =>
    app.post(`/api/phone/hooks/${name}`, async (req, reply) => {
      const p = (req.body ?? {}) as Record<string, string>;
      const given = req.headers['x-twilio-signature'] as string | undefined;
      const tokens = p.AccountSid ? await accounts.tokensFor(p.AccountSid) : [];
      if (!tokens.some((t) => validSignature(t, publicUrl + req.url, p, given))) throw forbidden('Bad signature');
      const xml = await handler(p, req.query as Record<string, string>);
      return reply.type('text/xml').send(xml ?? twiml());
    });
  const callId = (v: string | undefined) => parse(z.uuid(), v);
  hook('voice/browser', (p) => phones.browserJoins(callId(p.callId), p.From ?? '', p.CallSid));
  hook('voice/room', (p, q) => phones.room(callId(q.call), { event: p.StatusCallbackEvent ?? '', sid: p.CallSid ?? '', conferenceSid: p.ConferenceSid, endedBySid: p.CallSidEndingConference ?? '' }));
  hook('voice/customer', (p, q) => phones.customerPhone(callId(q.call), p.CallStatus ?? '', p.CallSid ?? ''));
  hook('voice/machine', (p, q) => phones.machine(callId(q.call), p.AnsweredBy ?? 'unknown', p.CallSid ?? ''));
  hook('voice/in', (p) => phones.incoming({ accountSid: p.AccountSid, to: p.To, from: p.From ?? '', sid: p.CallSid }));
  hook('voice/ring', (_p, q) => phones.ring(callId(q.call), Number(q.stage) || 0));
  hook('voice/voicemail', (_p, q) => phones.voicemail(callId(q.call)));
  hook('voice/bye', async () => twiml('<Hangup/>'));
  hook('voice/ended', (p) => phones.callerGone(p.CallSid));
  hook('voice/recording', (p, q) => phones.recordingReady(callId(q.call), p.RecordingSid ?? '', Number(p.RecordingDuration) || 0));
  hook('voice/hold', (_p, q) => phones.holdSound(callId(q.call)));
  hook('voice/notice', (_p, q) => phones.noticeSound(callId(q.call)));
  hook('voice/keys', async (_p, q) => twiml(`<Play digits="${String(q.d).replace(/[^0-9*#]/g, '')}"/>`));
  hook('text/in', (p) => phones.textIn({ accountSid: p.AccountSid, to: p.To, from: p.From, sid: p.MessageSid, body: p.Body ?? '',
    media: Array.from({ length: Math.min(10, Number(p.NumMedia) || 0) }, (_, i) => ({ url: p[`MediaUrl${i}`], mime: p[`MediaContentType${i}`] ?? '' })).filter((m) => m.url) }));
  hook('text/status', (p) => phones.textStatus(p.MessageSid, p.MessageStatus ?? '', Number(p.ErrorCode) || null));

  const tone = ringTone();
  app.get('/api/phone/hooks/ring.wav', async (_req, reply) => reply.type('audio/wav').header('cache-control', 'public, max-age=86400').send(tone));
  // audio and pictures for Twilio to fetch: only with an address the CRM signed
  app.get('/api/phone/media/:type/:a/:b/:signature', async (req, reply) => {
    const { type, a, b, signature } = req.params as Record<string, string>;
    if (!greetings.checkLink(type, a, b, signature)) throw notFound();
    if (type === 'g') return reply.type('audio/wav').send(await greetings.linkedAudio(a, b));
    if (Number(b) < Date.now()) throw notFound();
    const { f, data } = await phones.sharedFile(a);
    return sendFile(reply, f, data);
  });
}

/** Only types a browser shows without running anything open in the CRM; the rest download. */
function sendFile(reply: FastifyReply, f: { name: string; mime: string }, data: Buffer) {
  const safe = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|3gpp|quicktime)|audio\/[\w.-]+|application\/pdf)$/.test(f.mime);
  return reply.type(safe ? f.mime : 'application/octet-stream').header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=86400')
    .header('content-disposition', `${safe ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w. -]/g, '_')}"`).send(data);
}
/** Audio with ranges, so the player can jump to any moment. */
function sound(req: FastifyRequest, reply: FastifyReply, data: Buffer, mime: string) {
  reply.type(mime).header('accept-ranges', 'bytes').header('cache-control', 'private, no-cache');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!m || (!m[1] && !m[2])) return reply.send(data);
  const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
  if (start > end) return reply.code(416).header('content-range', `bytes */${data.length}`).send();
  return reply.code(206).header('content-range', `bytes ${start}-${end}/${data.length}`).send(data.subarray(start, end + 1));
}
