import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, settle } from './helpers.js';
import { InventoryService } from '../modules/inventory/service.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

async function project(name = 'Main St Motors') {
  const r = await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address: '1 Main St' });
  expect(r.status).toBe(200);
  return r.body.project as { id: string; intake_token: string };
}

async function user(email: string, projectId?: string) {
  const r = await s.call(s.adminAuth, 'POST', '/api/users', { email, name: email.split('@')[0], password: 'user-password-1', role: 'user', projectIds: projectId ? [projectId] : [] });
  expect(r.status).toBe(200);
  return { user: r.body.user as { id: string }, auth: await s.login(email, 'user-password-1') };
}

const mailbox = {
  from_name: 'Main St Motors', email: 'sales@mainst.test', smtp_host: 'smtp.test', smtp_port: 587, smtp_secure: false,
  smtp_user: 'sales', smtp_pass: 'pw', imap_host: 'imap.test', imap_port: 993, imap_secure: true, imap_user: 'sales', imap_pass: 'pw',
};

describe('core', () => {
  it('rejects bad login and requires login for the API', async () => {
    const bad = await s.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@test.com', password: 'wrong' } });
    expect(bad.statusCode).toBe(401);
    expect((await s.call(null, 'GET', '/api/projects')).status).toBe(401);
  });

  it('locks an account for a while after 5 wrong passwords', async () => {
    const login = (password: string) =>
      s.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@test.com', password } });
    for (let i = 0; i < 5; i++) expect((await login('wrong')).statusCode).toBe(401);
    const blocked = await login('admin-password-1');
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('rejects writes from look-alike localhost origins', async () => {
    const r = await s.app.inject({ method: 'POST', url: '/api/projects', headers: { origin: 'http://localhost.evil.test', cookie: s.adminAuth.cookie },
      payload: { name: 'X' } });
    expect(r.statusCode).toBe(403);
  });

  it('users only see their own projects; admins see all', async () => {
    const p1 = await project('One');
    await project('Two');
    const u = await user('u@test.com', p1.id);
    const mine = await s.call(u.auth, 'GET', '/api/projects');
    expect(mine.body.projects.map((p: any) => p.name)).toEqual(['One']);
    expect((await s.call(s.adminAuth, 'GET', '/api/projects')).body.projects).toHaveLength(2);
    expect((await s.call(u.auth, 'GET', '/api/users')).status).toBe(403);
    expect((await s.call(u.auth, 'DELETE', `/api/projects/${p1.id}`)).status).toBe(403);
  });

  it('copies basic templates into a new project, and deleting a copy leaves the basics', async () => {
    const p = await project();
    const t = await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/templates`);
    expect(t.body.templates.length).toBe(3);
    await s.call(s.adminAuth, 'DELETE', `/api/templates/${t.body.templates[0].id}`);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/templates`)).body.templates.length).toBe(2);
    expect((await s.call(s.adminAuth, 'GET', '/api/basic-templates')).body.templates.length).toBe(3);
  });
});

describe('intake and leads', () => {
  it("the leads list shows the customer's latest message", async () => {
    const p = await project();
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'm@x.com', message: 'Is the red one still there?' } });
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'm@x.com', message: 'Can I come Saturday?' } });
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'n@x.com' } });
    await settle(s);
    const leads = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads;
    expect(leads.find((l: any) => l.email === 'm@x.com').message).toBe('Can I come Saturday?');
    expect(leads.find((l: any) => l.email === 'n@x.com').message ?? '').toBe('');
  });

  it('a lead can be added by hand without a name, and gets the name when it is known later', async () => {
    const p = await project();
    const add = (b: object) => s.call(s.adminAuth, 'POST', '/api/leads', { projectId: p.id, channel: 'call', ...b });
    const r = await add({ first_name: ' ', last_name: '', phone: '(214) 555-0100' });
    expect(r.status).toBe(201);
    expect(r.body.lead).toMatchObject({ first_name: '', last_name: '', phone: '2145550100' });
    expect((await add({ email: 'noname@x.com' })).status).toBe(201);
    expect((await add({})).status).toBe(400); // still needs an email or phone
    const again = await add({ first_name: 'Ann', phone: '2145550100' });
    expect(again.body).toMatchObject({ created: false, lead: { id: r.body.lead.id, first_name: 'Ann' } });
  });

  it('creates project leads (nobody\'s name on them), and dedupes by email or phone', async () => {
    const p = await project();
    const a = await user('a@test.com', p.id);
    const b = await user('b@test.com', p.id);
    // admin created the project, so admin is a member too
    const send = (payload: object) => s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload });
    const r1 = await send({ first_name: 'Maria', email: 'maria@x.com', phone: '(555) 111-2222', vehicle: '2022 Honda Civic' });
    const r2 = await send({ name: 'Tom Ray', email: 'tom@x.com' });
    const r3 = await send({ name: 'Ann Lee', phone: '5553334444' });
    const r4 = await send({ name: 'Maria', phone: '555-111-2222', message: 'Still available?' });
    expect(r1.json().created).toBe(true);
    expect(r4.json()).toMatchObject({ created: false, leadId: r1.json().leadId });
    const leads = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads;
    expect(leads).toHaveLength(3);
    // leads belong to the project, not to a salesperson: nobody gets them by turns
    expect(leads.every((l: any) => l.assigned_to === null)).toBe(true);
    // every member of the project sees all of its leads
    for (const u of [a, b]) expect((await s.call(u.auth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads).toHaveLength(3);
    const maria = leads.find((l: any) => l.email === 'maria@x.com');
    expect(maria.phone).toBe('5551112222');
    expect((await send({ foo: 'bar' })).statusCode).toBe(202);
    expect((await s.app.inject({ method: 'POST', url: '/api/intake/nope', payload: {} })).statusCode).toBe(404);
  });

  it('the same email or phone is the same lead, even under another name, and the differences are noted', async () => {
    const p = await project();
    const send = async (payload: object) => (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload })).json();
    const first = await send({ name: 'Maria Diaz', email: 'maria@x.com', phone: '(555) 111-2222' });
    expect(await send({ name: 'Carlos Diaz', phone: '+1 555.111.2222', email: 'carlos@x.com' })).toMatchObject({ created: false, leadId: first.leadId });
    expect(await send({ name: 'Rosa', email: 'MARIA@x.com', phone: '5559998888' })).toMatchObject({ created: false, leadId: first.leadId });
    const { lead, timeline } = (await s.call(s.adminAuth, 'GET', `/api/leads/${first.leadId}`)).body;
    expect(lead).toMatchObject({ first_name: 'Maria', last_name: 'Diaz', email: 'maria@x.com', phone: '5551112222' });
    const notes = timeline.filter((e: any) => e.kind === 'inquiry').map((e: any) => e.body.note);
    expect(notes[1]).toBe('Repeat inquiry. Name given this time: Carlos Diaz. Email given this time: carlos@x.com.');
    expect(notes[2]).toBe('Repeat inquiry. Name given this time: Rosa. Phone given this time: (555) 999-8888.');
    // the same person in another project is that project's own lead
    const other = await project('Other');
    expect((await s.app.inject({ method: 'POST', url: `/api/intake/${other.intake_token}`, payload: { email: 'maria@x.com' } })).json().created).toBe(true);
  });

  it('a form sent several times at once makes one lead', async () => {
    const p = await project();
    const all = await Promise.all(Array.from({ length: 12 }, () => s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`,
      payload: { name: 'Ann', email: 'ann@x.com', phone: '5553334444' } })));
    expect(all.filter((r) => r.json().created)).toHaveLength(1);
    expect(new Set(all.map((r) => r.json().leadId)).size).toBe(1);
  });

  it('a lead cannot be edited into a duplicate of another one', async () => {
    const p = await project();
    const send = async (payload: object) => (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload })).json().leadId;
    await send({ name: 'Maria Diaz', email: 'maria@x.com', phone: '5551112222' });
    const id = await send({ name: 'Tom', email: 'tom@x.com' });
    const edit = (b: object) => s.call(s.adminAuth, 'PATCH', `/api/leads/${id}`, b);
    const r = await edit({ phone: '(555) 111-2222' });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('Another lead, Maria Diaz, already has this phone number');
    expect((await edit({ email: 'maria@x.com' })).status).toBe(400);
    expect((await edit({ first_name: 'Tomas', email: 'tom@x.com', phone: '5557778888' })).status).toBe(200);
  });

  it('reopens a lost lead as working, keeps a sold lead sold, and notes it', async () => {
    const p = await project();
    const send = (payload: object) => s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload });
    const lost = (await send({ name: 'L', email: 'l@x.com' })).json().leadId;
    const sold = (await send({ name: 'S', email: 's@x.com' })).json().leadId;
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lost}`, { status: 'lost', lost_reason: 'Bought elsewhere' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${sold}`, { status: 'sold' });
    await send({ email: 'l@x.com' });
    await send({ email: 's@x.com' });
    const l = (await s.call(s.adminAuth, 'GET', `/api/leads/${lost}`)).body;
    const so = (await s.call(s.adminAuth, 'GET', `/api/leads/${sold}`)).body;
    expect(l.lead.status).toBe('working');
    expect(so.lead.status).toBe('sold');
    expect(l.timeline.at(-1).body.note).toMatch(/Reopened as Working/);
    expect(so.timeline.at(-1).body.note).toMatch(/stays Sold/);
  });

  it('hides leads from users outside the project', async () => {
    const p = await project();
    const other = await project('Other');
    const u = await user('u@test.com', other.id);
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'z@x.com' } })).json().leadId;
    expect((await s.call(u.auth, 'GET', `/api/leads/${id}`)).status).toBe(404);
    expect((await s.call(u.auth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads).toHaveLength(0);
    // without a project: only leads from projects they belong to (used by the Potential page)
    expect((await s.call(u.auth, 'GET', '/api/leads')).body.leads).toHaveLength(0);
  });

  it('deleting a user takes their name off their open leads, which stay in the project', async () => {
    const p = await project();
    const a = await user('a@test.com', p.id);
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'q@x.com' } })).json().leadId;
    expect((await s.call(a.auth, 'PATCH', `/api/leads/${id}`, { assigned_to: a.user.id })).status).toBe(200);
    const del = await s.call(s.adminAuth, 'DELETE', `/api/users/${a.user.id}`);
    expect(del.body.leadsReassigned).toBe(1);
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}`)).body.lead;
    expect(lead).toMatchObject({ assigned_to: null, project_id: p.id });
  });
});

describe('AI email drafts (gate 1)', () => {
  async function ready() {
    const p = await project();
    expect((await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' })).status).toBe(200);
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/ai-guide`, { guide: 'Always offer a test drive on Saturday.' });
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'custom', body: 'Ada\nMain St Motors\n(555) 000-0000' });
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic', price: 21000 });
    // first IMAP check sets the starting point
    await s.services.email.poll(p.id);
    return p;
  }

  it('a new lead gets a first-email draft that follows the guide; sending adds the signature', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`,
      payload: { first_name: 'Maria', email: 'maria@x.com', vehicle: 'Civic', message: 'Is the Civic available?' } })).json().leadId;
    await settle(s);
    const prompt = s.provider.calls[0].user;
    expect(prompt).toContain('Always offer a test drive on Saturday.');
    expect(prompt).toContain('2022 Honda Civic ($21,000)');
    expect(prompt).toContain('Is the Civic available?');
    const d = await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`);
    expect(d.body.drafts).toHaveLength(1);
    expect(d.body.drafts[0]).toMatchObject({ kind: 'first', status: 'ready', subject: 'About your inquiry' });
    expect(s.transport.sent).toHaveLength(0); // nothing goes out by itself

    const draftId = d.body.drafts[0].id;
    await s.call(s.adminAuth, 'PATCH', `/api/drafts/${draftId}`, { body: 'Edited body' });
    const sent = await s.call(s.adminAuth, 'POST', `/api/drafts/${draftId}/send`);
    expect(sent.status).toBe(200);
    expect(s.transport.sent[0]).toMatchObject({ to: 'maria@x.com', subject: 'About your inquiry', text: 'Edited body\n\nAda\nMain St Motors\n(555) 000-0000' });
    expect(s.transport.sent[0].from).toBe('"Main St Motors" <sales@mainst.test>');
    expect((await s.call(s.adminAuth, 'POST', `/api/drafts/${draftId}/send`)).status).toBe(400); // no double send
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}`)).body;
    expect(lead.lead.status).toBe('working');
    expect(lead.timeline.map((e: any) => e.kind)).toContain('email_out');
  });

  it('bold, headings and lists from the AI reach the editor, the customer and the next AI change', async () => {
    const p = await ready();
    s.provider.body = 'Hi Maria,\n\nThe **Civic** is **$21,000**.\n\n## The car\n- One owner\n- 32,000 miles';
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`,
      payload: { first_name: 'Maria', email: 'bold@x.com', vehicle: 'Civic' } })).json().leadId;
    await settle(s);
    const d = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts[0];
    expect(d.body_html).toContain('<b>Civic</b>');
    expect((await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue[0].draft.body_html).toBe(d.body_html);

    const next = (await s.call(s.adminAuth, 'POST', `/api/leads/${id}/drafts`, { instructions: 'shorter',
      current: { subject: 'x', body: 'flat', html: d.body_html } })).body.draft;
    expect(s.provider.calls.at(-1)!.user).toContain(s.provider.body);
    s.provider.body = null;

    // sent as is, without the editor's HTML
    expect((await s.call(s.adminAuth, 'POST', `/api/drafts/${next.id}/send`)).status).toBe(200);
    const mail = s.transport.sent.at(-1)!;
    expect(mail.html).toContain('The <b>Civic</b> is <b>$21,000</b>.');
    expect(mail.html).toContain('<li>One owner</li>');
    expect(mail.text).toContain('The Civic is $21,000.\n\nThe car\n• One owner\n• 32,000 miles');
    expect((await s.sql`select edited from ai_drafts where id = ${next.id}`)[0].edited).toBe(false);
  });

  it('send queue: ready drafts across leads, newest first, gone once sent or discarded', async () => {
    const p = await ready();
    const send = (email: string, first_name: string) => s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { first_name, email } });
    const a = (await send('a@x.com', 'Ann')).json().leadId;
    await settle(s);
    const b = (await send('b@x.com', 'Bob')).json().leadId;
    await send('', 'NoEmail'); // no email address: never in the queue
    await settle(s);
    let q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body;
    expect(q.queue.map((r: any) => r.lead.id)).toEqual([b, a]);
    expect(q.queue[0].draft).toMatchObject({ status: 'ready', subject: 'About your inquiry' });

    expect((await s.call(s.adminAuth, 'POST', `/api/drafts/${q.queue[1].draft.id}/send`, { body: 'Hi Ann' })).status).toBe(200);
    q = (await s.call(s.adminAuth, 'GET', '/api/drafts/queue')).body;
    expect(q.queue.map((r: any) => r.lead.id)).toEqual([b]);
    expect((await s.call(s.adminAuth, 'GET', '/api/drafts/queue?mine=1')).body.queue.every((r: any) => r.lead.assigned_to === s.admin.id)).toBe(true);

    const other = await project('Other');
    const u = await user('q@test.com', other.id);
    expect((await s.call(u.auth, 'GET', '/api/drafts/queue')).body.queue).toHaveLength(0);
    expect((await s.call(u.auth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue).toHaveLength(0);

    await s.call(s.adminAuth, 'DELETE', `/api/drafts/${q.queue[0].draft.id}`);
    expect((await s.call(s.adminAuth, 'GET', '/api/drafts/queue')).body.queue).toHaveLength(0);
  });

  it('send queue: a flaky AI is retried, and "check for missing first emails" fills the gaps', async () => {
    const p = await ready();
    s.services.ai.retryDelayMs = 0;
    const real = s.provider.draft.bind(s.provider);
    // every other call fails, like a provider that rate-limits a burst of new leads
    let n = 0;
    s.provider.draft = async (req) => { if (n++ % 2 === 1) throw new Error('429 rate limited'); return real(req); };
    const send = (email: string, first_name: string) => s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { first_name, email } });
    const ids = (await Promise.all(['a', 'b', 'c', 'd'].map((x) => send(`${x}@x.com`, x)))).map((r) => r.json().leadId);
    await settle(s);
    let q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body;
    expect(q.queue.map((r: any) => r.lead.id).sort()).toEqual([...ids].sort()); // retries got all four
    expect(q.drafting).toBe(0);

    // the AI is down for good: first emails fail, and the leads are missing from the queue
    s.provider.draft = async () => { throw new Error('AI is down'); };
    const e = (await send('e@x.com', 'e')).json().leadId;
    const f = (await send('f@x.com', 'f')).json().leadId;
    await settle(s);
    // and one lead's draft was cut off mid-write a while ago (a restart)
    const g = (await send('g@x.com', 'g')).json().leadId;
    await settle(s);
    await s.sql`update ai_drafts set status = 'generating', updated_at = now() - interval '1 hour' where lead_id = ${g}`;
    q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body;
    expect(q.queue).toHaveLength(4);

    // the AI works again; the button writes the missing ones and leaves the rest alone
    s.provider.draft = real;
    const before = s.provider.calls.length;
    const r = await s.call(s.adminAuth, 'POST', '/api/drafts/queue/refresh', { projectId: p.id });
    expect(r.body).toEqual({ drafting: 3 });
    await settle(s);
    expect(s.provider.calls.length - before).toBe(3);
    q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body;
    expect(q.queue.map((x: any) => x.lead.id).sort()).toEqual([...ids, e, f, g].sort());
    expect((await s.call(s.adminAuth, 'POST', '/api/drafts/queue/refresh', { projectId: p.id })).body).toEqual({ drafting: 0 });

    // a lead that was already emailed is not drafted again
    await s.call(s.adminAuth, 'POST', `/api/drafts/${q.queue.find((x: any) => x.lead.id === e).draft.id}/send`);
    await s.sql`update ai_drafts set status = 'discarded' where lead_id = ${e}`;
    expect((await s.call(s.adminAuth, 'POST', '/api/drafts/queue/refresh', { projectId: p.id })).body).toEqual({ drafting: 0 });

    const other = await project('Other2');
    const u = await user('q2@test.com', other.id);
    expect((await s.call(u.auth, 'POST', '/api/drafts/queue/refresh', { projectId: p.id })).status).toBe(404);
  });

  it('a change with AI keeps the version before it until the new one is ready', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Kim', email: 'kim@x.com' } })).json().leadId;
    await settle(s);
    const queue = async () => (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue;
    const [before] = await queue();
    const change = () => s.call(s.adminAuth, 'POST', `/api/leads/${id}/drafts`, { instructions: 'shorter', current: { subject: 'Hi', body: 'Long text' } });
    const usual = s.provider.draft;
    try {
      // still being written: the lead stays in the queue with its email
      let finish = () => {}, began = () => {};
      const started = new Promise<void>((r) => { began = r; });
      s.provider.draft = async () => { began(); await new Promise<void>((r) => { finish = r; }); return { subject: 'Hi', body: 'Short text' }; };
      const run = change();
      await started;
      expect((await queue()).map((x: any) => x.draft.id)).toEqual([before.draft.id]);
      finish();
      const { draft } = (await run).body;
      expect(draft).toMatchObject({ status: 'ready', body: 'Short text' });
      expect((await queue()).map((x: any) => x.draft.id)).toEqual([draft.id]);
      expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts).toHaveLength(1);

      // in the background: the answer comes at once, and the draft can be asked for until it is done
      const bg = await s.call(s.adminAuth, 'POST', `/api/leads/${id}/drafts`, { instructions: 'again', background: true });
      expect(bg.body.draft.status).toBe('generating');
      const look = (auth = s.adminAuth) => s.call(auth, 'GET', `/api/drafts/${bg.body.draft.id}`);
      expect((await look()).body.draft.status).toBe('generating');
      const other = await user('bg@test.com', (await project('Other bg')).id);
      expect((await look(other.auth)).status).toBe(404);
      await new Promise((r) => setTimeout(r, 200));
      finish();
      await settle(s);
      expect((await look()).body.draft).toMatchObject({ status: 'ready', body: 'Short text' });
      expect((await queue()).map((x: any) => x.draft.id)).toEqual([bg.body.draft.id]);

      // the AI fails: the last good version is still there to send
      s.provider.draft = async () => { throw new Error('AI is down'); };
      expect((await change()).body.draft).toMatchObject({ status: 'failed', error: 'AI is down' });
      expect((await queue()).map((x: any) => x.draft.id)).toEqual([bg.body.draft.id]);
    } finally { s.provider.draft = usual; }
  });

  it('send queue replies: whole thread waiting, formatted text, uploaded pictures, templates', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Rita', email: 'rita@x.com' } })).json().leadId;
    await settle(s);
    let q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue;
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ section: 'first', lastIn: null });
    await s.call(s.adminAuth, 'POST', `/api/drafts/${q[0].draft.id}/send`);
    expect((await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue).toHaveLength(0);

    // the customer answers; with auto reply drafts off it waits in Replies with no draft
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/ai-guide`, { auto_reply_draft: false });
    s.transport.inbox.push({ uid: 1, messageId: '<in-r@x.com>', inReplyTo: null, references: '', fromAddr: 'rita@x.com',
      toAddrs: 'sales@mainst.test', subject: 'Re: About your inquiry', text: 'Do you take trade-ins?', html: null, date: new Date() });
    await s.services.email.poll(p.id);
    await settle(s);
    q = (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue;
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ section: 'reply', draft: null, lastIn: { subject: 'Re: About your inquiry' } });

    // templates: filled for this lead, unknown values stay in brackets
    const tpl = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/templates`, { name: 'Trade', subject: 'Trade-in', body: 'Hi [customer first name], call [dealership phone].' })).body.template;
    const filled = (await s.call(s.adminAuth, 'POST', `/api/leads/${id}/fill-template`, { templateId: tpl.id })).body;
    expect(filled.body).toContain('Hi Rita');
    const other = await project('Elsewhere');
    const foreign = (await s.call(s.adminAuth, 'GET', `/api/projects/${other.id}/templates`)).body.templates[0];
    expect((await s.call(s.adminAuth, 'POST', `/api/leads/${id}/fill-template`, { templateId: foreign.id })).status).toBe(404);

    // the AI uses templates for replies and can revise the current text
    await s.call(s.adminAuth, 'POST', `/api/leads/${id}/drafts`, { instructions: 'shorter', current: { subject: 'Re: x', body: 'My current words' } });
    expect(s.provider.calls.at(-1)!.user).toContain('# Current draft (revise this one)');
    expect(s.provider.calls.at(-1)!.user).toContain('My current words');
    expect(s.provider.calls.at(-1)!.user).toContain('## Trade');

    // a picture from the computer, just for this email
    const img = await (await import('sharp')).default({ create: { width: 40, height: 30, channels: 3, background: '#cc3333' } }).png().toBuffer();
    const boundary = '----crmtest';
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="my car.png"\r\nContent-Type: image/png\r\n\r\n`),
      img, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const up = await s.app.inject({ method: 'POST', url: `/api/leads/${id}/uploads`, payload,
      headers: { cookie: s.adminAuth.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    expect(up.statusCode).toBe(200);
    const upload = up.json().uploads[0];
    expect(upload).toMatchObject({ file_name: 'my car.jpg', mime: 'image/jpeg' });
    expect((await s.app.inject({ method: 'GET', url: `/api/uploads/${upload.id}`, headers: { cookie: s.adminAuth.cookie } })).statusCode).toBe(200);
    const stranger = await user('nosy@test.com', other.id);
    expect((await s.app.inject({ method: 'GET', url: `/api/uploads/${upload.id}`, headers: { cookie: stranger.auth.cookie } })).statusCode).toBe(404);

    // formatted reply: unsafe parts removed, plain text made from it, threaded to their email
    const html = '<p><b>Yes</b> we do, <span style="color:#cc0000;position:fixed">see</span> <a href="javascript:alert(1)">x</a><script>bad()</script></p><ul><li>One</li></ul>';
    const sent = await s.call(s.adminAuth, 'POST', `/api/leads/${id}/emails`, { subject: 'Re: About your inquiry', html, replyToEmailId: q[0].lastIn.id, uploadIds: [upload.id] });
    expect(sent.status).toBe(200);
    const mail = s.transport.sent.at(-1)!;
    expect(mail.html).toContain('<b>Yes</b>');
    expect(mail.html).toContain('color:#cc0000');
    expect(mail.html).not.toContain('position');
    expect(mail.html).not.toContain('script');
    expect(mail.html).not.toContain('javascript');
    expect(mail.text.startsWith('Yes we do, see x\n• One')).toBe(true);
    expect(mail.inReplyTo).toBe('<in-r@x.com>');
    expect(mail.attachments!.map((a) => a.filename)).toEqual(['my car.jpg']);
    expect((await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue).toHaveLength(0);
  });

  it('a customer reply gets a reply draft, threaded to their email', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Maria', email: 'maria@x.com' } })).json().leadId;
    await settle(s);
    const first = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts[0];
    await s.call(s.adminAuth, 'POST', `/api/drafts/${first.id}/send`);
    s.transport.inbox.push({ uid: 1, messageId: '<in-1@x.com>', inReplyTo: '<out-1@crm.test>', references: '<out-1@crm.test>',
      fromAddr: 'Maria@X.com', toAddrs: 'sales@mainst.test', subject: 'Re: About your inquiry',
      text: 'Can I come Saturday at 10?\n\nOn Wed, Dec 10, 2026 Sales wrote:\n> old text', html: null, date: new Date() });
    expect(await s.services.email.poll(p.id)).toBe(1);
    expect(await s.services.email.poll(p.id)).toBe(0); // not imported twice
    await settle(s);
    const drafts = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts;
    const reply = drafts.find((d: any) => d.kind === 'reply');
    expect(reply).toMatchObject({ status: 'ready', subject: 'Re: test' });
    expect(s.provider.calls.at(-1)!.user).toContain('Can I come Saturday at 10?');
    expect(s.provider.calls.at(-1)!.user).not.toContain('old text');
    await s.call(s.adminAuth, 'POST', `/api/drafts/${reply.id}/send`);
    expect(s.transport.sent[1]).toMatchObject({ inReplyTo: '<in-1@x.com>', references: '<out-1@crm.test> <in-1@x.com>' });
  });

  it('conversation: a reply marks it unread and unarchives it; star, pin, archive and delete', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Maria', email: 'maria@x.com' } })).json().leadId;
    const other = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Bob', email: 'bob@x.com' } })).json().leadId;
    await settle(s);
    await s.call(s.adminAuth, 'POST', `/api/leads/${id}/emails`, { subject: 'Hello', text: 'Hi Maria' });
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${id}/conversation`, { pinned: true, starred: true, archived: true })).body.lead)
      .toMatchObject({ email_pinned: true, email_starred: true, email_unread: false });
    // pinned leads come first in the list
    expect((await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads.map((l: any) => l.id)).toEqual([id, other]);
    s.transport.inbox.push({ uid: 1, messageId: '<in-1@x.com>', inReplyTo: '<out-1@crm.test>', references: '', fromAddr: 'maria@x.com',
      toAddrs: 'sales@mainst.test', subject: 'Re: Hello', text: 'Is it still there?', html: null, date: new Date() });
    await s.services.email.poll(p.id);
    await settle(s);
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}`)).body.lead;
    expect(lead).toMatchObject({ email_unread: true, email_archived_at: null });
    // archived: off the Send queue until they write again
    expect((await s.call(s.adminAuth, 'GET', '/api/drafts/queue')).body.queue.some((i: any) => i.lead.id === id)).toBe(true);
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id}/conversation`, { archived: true, unread: false });
    expect((await s.call(s.adminAuth, 'GET', '/api/drafts/queue')).body.queue.some((i: any) => i.lead.id === id)).toBe(false);
    // one email, then the rest; the lead stays
    const emails = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails;
    expect((await s.call(s.adminAuth, 'DELETE', `/api/emails/${emails[0].id}`)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/leads/${id}/emails`)).body.deleted).toBe(1);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails).toEqual([]);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}`)).status).toBe(200);
  });

  it('scheduled emails go out by themselves with the signature, and can be cancelled', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Maria', email: 'maria@x.com' } })).json().leadId;
    await settle(s);
    const draft = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts[0];
    const later = new Date(Date.now() + 3600_000).toISOString();
    expect((await s.call(s.adminAuth, 'POST', `/api/leads/${id}/scheduled`, { subject: 'Hi', text: 'Hi', sendAt: new Date(Date.now() - 3600_000).toISOString() })).status).toBe(400);
    const r = await s.call(s.adminAuth, 'POST', `/api/leads/${id}/scheduled`, { subject: 'About the Civic', html: '<b>See you Saturday</b>', sendAt: later, draftId: draft.id });
    expect(r.status).toBe(200);
    const status = async () => (await s.sql`select status from ai_drafts where id = ${draft.id}`)[0].status;
    expect(await status()).toBe('discarded');
    expect(await s.services.email.sendDue()).toBe(0);
    expect(s.transport.sent).toHaveLength(0);
    expect(await s.services.email.sendDue(new Date(Date.now() + 2 * 3600_000))).toBe(1);
    expect(s.transport.sent[0]).toMatchObject({ to: 'maria@x.com', subject: 'About the Civic' });
    expect(s.transport.sent[0].text).toContain('Main St Motors');
    expect(s.transport.sent[0].html).toContain('<b>See you Saturday</b>');
    expect(await status()).toBe('sent');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/scheduled`)).body.scheduled).toEqual([]);
    expect(await s.services.email.sendDue(new Date(Date.now() + 2 * 3600_000))).toBe(0); // only once
    // cancel: it comes back for editing and never goes out
    const c = (await s.call(s.adminAuth, 'POST', `/api/leads/${id}/scheduled`, { subject: 'Re: About the Civic', text: 'Still on?', sendAt: later })).body.scheduled;
    expect((await s.call(s.adminAuth, 'DELETE', `/api/scheduled/${c.id}`)).body.scheduled).toMatchObject({ status: 'cancelled', text_body: 'Still on?' });
    expect(await s.services.email.sendDue(new Date(Date.now() + 2 * 3600_000))).toBe(0);
    expect(s.transport.sent).toHaveLength(1);
  });

  it('a scheduled email cut off by a restart shows as not sent, is not sent twice, and can be cancelled', async () => {
    const p = await ready();
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name: 'Maria', email: 'maria@x.com' } })).json().leadId;
    await settle(s);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const c = (await s.call(s.adminAuth, 'POST', `/api/leads/${id}/scheduled`, { subject: 'Hi', text: 'Hi', sendAt: at })).body.scheduled;
    await s.sql`update scheduled_emails set status = 'sending' where id = ${c.id}`;
    expect(await s.services.email.recoverInterrupted()).toBe(1);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/scheduled`)).body.scheduled[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('restarted') });
    expect(await s.services.email.sendDue(new Date(Date.now() + 2 * 3600_000))).toBe(0);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/scheduled/${c.id}`)).status).toBe(200);
  });

  it('send queue: a reply shows even with an older follow-up planned; no first email once we wrote by hand or the lead is lost', async () => {
    const p = await ready();
    const add = async (name: string) => (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name, email: `${name}@x.com` } })).json().leadId;
    const [maria, bob, cat] = [await add('maria'), await add('bob'), await add('cat')];
    await settle(s);
    const queue = async () => (await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue.map((i: any) => `${i.lead.first_name}:${i.section}`).sort();
    expect(await queue()).toEqual(['bob:first', 'cat:first', 'maria:first']);
    // typed by hand instead of using the draft, then a follow-up planned
    await s.call(s.adminAuth, 'POST', `/api/leads/${maria}/emails`, { subject: 'Hello', text: 'Hi Maria' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${bob}`, { status: 'lost', lost_reason: 'Bought elsewhere' });
    expect(await queue()).toEqual(['cat:first']);
    const at = new Date(Date.now() + 86400_000).toISOString();
    await s.call(s.adminAuth, 'POST', `/api/leads/${maria}/scheduled`, { subject: 'Still interested?', text: 'Hi', sendAt: at });
    s.transport.inbox.push({ uid: 1, messageId: '<in-1@x.com>', inReplyTo: null, references: '', fromAddr: 'maria@x.com',
      toAddrs: 'sales@mainst.test', subject: 'Re: Hello', text: 'Yes!', html: null, date: new Date() });
    await s.services.email.poll(p.id);
    await settle(s);
    expect(await queue()).toEqual(['cat:first', 'maria:reply']);
    // an answer planned after they wrote does take it off
    await s.call(s.adminAuth, 'POST', `/api/leads/${maria}/scheduled`, { subject: 'Re: Hello', text: 'Great', sendAt: at });
    expect(await queue()).toEqual(['cat:first']);
  });

  it('a user can ask for a new draft with extra instructions', async () => {
    const p = await ready();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/ai-guide`, { auto_first_draft: false });
    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'k@x.com' } })).json().leadId;
    await settle(s);
    expect(s.provider.calls).toHaveLength(0);
    const r = await s.call(s.adminAuth, 'POST', `/api/leads/${id}/drafts`, { instructions: 'Mention we are open Sunday' });
    expect(r.body.draft.status).toBe('ready');
    expect(s.provider.calls[0].user).toContain('Mention we are open Sunday');
  });

  it('AI settings never return the key, and switching provider needs a new key', async () => {
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-secret' });
    const g = await s.call(s.adminAuth, 'GET', '/api/admin/ai');
    expect(g.body.settings).toEqual({ provider: 'claude', model: 'claude-opus-5-5', base_url: '', has_api_key: true });
    expect(JSON.stringify(g.body)).not.toContain('sk-secret');
    expect((await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'openai' })).status).toBe(400);
    expect((await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'openai', apiKey: 'sk-o' })).status).toBe(400); // needs a model
    expect((await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'openai', apiKey: 'sk-o', model: 'some-model' })).body.settings.provider).toBe('openai');
    const mb = await s.call(s.adminAuth, 'GET', `/api/projects/${(await project()).id}/mailbox`);
    expect(mb.body.mailbox).toBeNull();
  });
});

describe('global settings', () => {
  it('default templates: untouched copies follow the admin, edited ones stay, restore brings defaults back', async () => {
    const p = await project();
    const u = await user('u@test.com', p.id);
    const basics = (await s.call(s.adminAuth, 'GET', '/api/basic-templates')).body.templates;
    const mine = (await s.call(u.auth, 'GET', `/api/projects/${p.id}/templates`)).body.templates;
    const [a, b] = basics;
    const copyA = mine.find((t: any) => t.copied_from === a.id);
    const copyB = mine.find((t: any) => t.copied_from === b.id);
    expect((await s.call(u.auth, 'PATCH', `/api/templates/${copyB.id}`, { body: 'My own wording' })).status).toBe(200);
    expect((await s.call(u.auth, 'PATCH', `/api/templates/${a.id}`, { body: 'x' })).status).toBe(403); // defaults are admin only
    await s.call(s.adminAuth, 'PATCH', `/api/templates/${a.id}`, { body: 'New default A' });
    await s.call(s.adminAuth, 'PATCH', `/api/templates/${b.id}`, { body: 'New default B' });
    let now = (await s.call(u.auth, 'GET', `/api/projects/${p.id}/templates`)).body.templates;
    expect(now.find((t: any) => t.id === copyA.id).body).toBe('New default A');
    expect(now.find((t: any) => t.id === copyB.id).body).toBe('My own wording');
    await s.call(u.auth, 'POST', `/api/projects/${p.id}/templates`, { name: 'Extra', body: 'Project only' });
    await s.call(u.auth, 'DELETE', `/api/templates/${copyA.id}`);
    const r = await s.call(u.auth, 'POST', `/api/projects/${p.id}/templates/restore-defaults`);
    now = r.body.templates;
    expect(now).toHaveLength(4);
    expect(now.find((t: any) => t.copied_from === b.id).body).toBe('New default B');
    expect(now.some((t: any) => t.name === 'Extra')).toBe(true);
    // another project is not touched
    const other = await project('Other');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${other.id}/templates`)).body.templates).toHaveLength(3);
  });

  it('[bracket] variables fill from the lead, car, salesperson, project and policies; rules go last', async () => {
    const p1 = await project('One');
    const p2 = await project('Two');
    const u = await user('u@test.com', p1.id);
    await s.call(s.adminAuth, 'PATCH', `/api/users/${s.admin.id}`, { title: 'Sales Manager' });
    for (const p of [p1, p2]) {
      await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
      await s.services.email.poll(p.id);
    }
    const pr = await s.call(u.auth, 'PATCH', `/api/projects/${p1.id}`, { phone: '(214) 555-0100', street: '2500 Main St', city: 'Dallas', region: 'TX', postal_code: '75201' });
    expect(pr.body.project.address).toBe('2500 Main St, Dallas, TX 75201'); // the one-line address follows the parts
    await s.call(s.adminAuth, 'POST', `/api/projects/${p1.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic', trim: 'EX', price: 21500, color: 'Blue', stock_number: 'H22', engine: '2.0L I4', warranty: '90 days powertrain' });
    await s.call(u.auth, 'PUT', `/api/projects/${p1.id}/policies`, { trade_in: 'We take trade-ins of any make', apr: 'from 4.9%' });
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
    expect((await s.call(u.auth, 'PUT', '/api/ai/global-instructions', { instructions: 'x' })).status).toBe(403); // admins only
    expect((await s.call(s.adminAuth, 'PUT', '/api/ai/global-instructions', {
      instructions: 'Hi [customer first name] ([Customer Location], ZIP [customer destination postal code]). [year] [car] [trim], [price], engine [engine]. Warranty: [confirmed warranty information]. Trade-in: [confirmed trade-in policy]. APR [financing APR]. Call [dealership phone], [dealership street address], [dealership city]. From [salesperson name], [salesperson title]. Shipping: [confirmed shipping policy]. Keep [1] as is. Old {{first_name}}.',
    })).status).toBe(200);
    const names = (await s.call(u.auth, 'GET', '/api/ai/variables')).body.variables.map((v: any) => v.name);
    expect(names).toEqual(expect.arrayContaining(['salesperson title', 'customer destination postal code', 'listing URL', 'financing APR', 'confirmed business policies']));
    expect(names).toHaveLength(49);

    await s.app.inject({ method: 'POST', url: `/api/intake/${p1.intake_token}`, payload: { email: 'a@x.com', first_name: 'Ann', phone: '(305) 555-0144', zip: '33101', vehicle: '2022 Honda Civic' } });
    await settle(s);
    const first = s.provider.calls[0].user;
    expect(first).toContain('Hi Ann (Florida, ZIP 33101). 2022 Honda Civic EX, $21,500, engine 2.0L I4. Warranty: 90 days powertrain. Trade-in: We take trade-ins of any make. APR from 4.9%. Call (214) 555-0100, 2500 Main St, Dallas. From Main St Motors, [salesperson title].'); // written before anyone picks up the lead
    // empty ones stay as [brackets] for the AI to write around; other brackets are untouched; old names still work
    expect(first).toContain('Shipping: [confirmed shipping policy]. Keep [1] as is. Old Ann.');
    expect(first).toContain('# Confirmed business policies\nTrade-in: We take trade-ins of any make\nAPR: from 4.9%');
    expect(first).toContain('# The car the customer asked about (confirmed details)\nCar: 2022 Honda Civic EX');
    expect(first.indexOf('# Rules you must follow')).toBeGreaterThan(first.indexOf('# Task'));
    const lead = (await s.call(u.auth, 'GET', `/api/leads?projectId=${p1.id}`)).body.leads[0];
    expect(lead.postal_code).toBe('33101');
    const draft = (await s.call(u.auth, 'GET', `/api/leads/${lead.id}/drafts`)).body.drafts[0];
    expect(draft.prompt).toBe(first);

    // another project: its own details, no car match
    await s.app.inject({ method: 'POST', url: `/api/intake/${p2.intake_token}`, payload: { email: 'b@x.com', first_name: 'Bo' } });
    await settle(s);
    expect(s.provider.calls[1].user).toContain('Hi Bo ([Customer Location], ZIP [customer destination postal code]). [year] [car] [trim]');
    expect(s.provider.calls[1].user).not.toContain('Civic');

    // whoever asks for a draft is the salesperson writing it
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/drafts`, {});
    expect(s.provider.calls.at(-1)!.user).toContain('From Main St Motors, Sales Manager.');
  });

  it('signatures: 4 styles from the project and the sender, or custom; added as HTML and text', async () => {
    const p = await project('One');
    await s.call(s.adminAuth, 'PATCH', `/api/users/${s.admin.id}`, { title: 'GM' });
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}`, { dealership: 'One Motors <&>', phone: '(214) 555-0100', website: 'onemotors.test', disclaimer: 'Prices exclude tax.' });
    const opts = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/signature`)).body;
    expect(opts.style).toBe('simple'); // a new project starts with a ready-made one
    expect(opts.options.map((o: any) => o.style)).toEqual(['simple', 'accent', 'compact', 'formal']);
    for (const o of opts.options) {
      expect(o.html).toContain('Ada Admin');
      expect(o.html).toContain('One Motors &lt;&amp;&gt;');
      expect(o.html).toContain('href="https://onemotors.test"');
      expect(o.html).toContain('Prices exclude tax.');
    }
    expect((await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'fancy' })).status).toBe(400);
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'compact' });
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'z@x.com' } });
    await settle(s);
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    const mail = s.transport.sent.at(-1)!;
    // with a mailbox, name and email come from the project's mailbox, not the CRM login
    expect(mail.text).toBe('Hello\n\nMain St Motors · GM · One Motors <&>\n(214) 555-0100 · sales@mainst.test · onemotors.test\n\nPrices exclude tax.');
    expect(mail.html).toContain('<b>Main St Motors</b> · GM · One Motors &lt;&amp;&gt;');
    const after = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/signature`)).body;
    for (const o of after.options) { expect(o.html).toContain('sales@mainst.test'); expect(o.html).not.toContain('admin@test.com'); }
    // each ready-made one can be edited; empty lines drop out, and an empty edit goes back to the default
    const ed = (await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'formal', edits: { formal: 'Best regards,\n[salesperson name]\n---\n[dealership name]\nCell: [dealership phone]\nFax: [shipping policy]\n[confirmed shipping policy]' } })).body;
    const formal = ed.options.find((o: any) => o.style === 'formal');
    expect(formal.edited).toBe(true);
    expect(formal.html).toContain('Best regards,');
    expect(formal.html).toContain('Cell: <a href="tel:2145550100"');
    expect(formal.html).toContain('Fax: [shipping policy]'); // unknown brackets are left as typed
    expect(ed.options.find((o: any) => o.style === 'simple').edited).toBe(false);
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    expect(s.transport.sent.at(-1)!.text).toBe('Hello\n\nBest regards,\nMain St Motors\n—\nOne Motors <&>\nCell: (214) 555-0100\nFax: [shipping policy]\n\nPrices exclude tax.');
    const prev = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/signature/preview`, { style: 'accent', lines: 'Hi from [dealership name]' })).body;
    expect(prev.text).toContain('Hi from One Motors <&>');
    const reset = (await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'formal', edits: { formal: '' } })).body;
    expect(reset.options.find((o: any) => o.style === 'formal').edited).toBe(false);
    expect((await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'formal', edits: { fancy: 'x' } })).status).toBe(400);
    // a sender name equal to the dealership name is not shown twice
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}`, { dealership: 'Main St Motors' });
    const same = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/signature`)).body.options.find((o: any) => o.style === 'compact');
    expect(same.html.split('Main St Motors').length - 1).toBe(1);
  });

  it('signatures: a custom one can be HTML; it is cleaned of anything that could run and sent as HTML and text', async () => {
    const p = await project('Html');
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}`, { dealership: 'Html Motors', phone: '(214) 555-0100', website: 'htmlmotors.test' });
    const src = '<table cellpadding="0"><tr><td style="border-left:3px solid #1d4ed8;padding-left:10px"><img src="https://cdn.test/logo.png" width="90" onerror="alert(1)"></td>'
      + '<td><b>[salesperson name]</b><br><a href="[dealership website]">[dealership website]</a> · <a href="tel:[dealership phone]">[dealership phone]</a></td></tr></table>'
      + '<script>alert(1)</script><a href="javascript:alert(1)">bad</a><div style="background:url(https://evil.test/x)">[dealership name]</div><iframe src="https://evil.test"></iframe>';
    const prev = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/signature/preview`, { style: 'custom', format: 'html', lines: src })).body;
    for (const bad of ['<script', 'onerror', 'javascript:', 'url(', '<iframe', 'evil.test']) expect(prev.html).not.toContain(bad);
    expect(prev.html).toContain('<img src="https://cdn.test/logo.png" width="90" />');
    expect(prev.html).toContain('<a href="https://htmlmotors.test" target="_blank" rel="noopener">htmlmotors.test</a>');
    expect(prev.html).toContain('href="tel:2145550100"');
    expect(prev.html).toContain('border-left:3px solid #1d4ed8');
    // saving HTML keeps the text version, and switching back to text uses it again
    const saved = (await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'custom', body: 'Plain [dealership name]', html_body: src, custom_format: 'html' })).body;
    expect(saved).toMatchObject({ style: 'custom', body: 'Plain [dealership name]', html_body: src, custom_format: 'html' });
    expect(saved.custom_html).toContain('htmlmotors.test</a>');
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'h@x.com' } });
    await settle(s);
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    const mail = s.transport.sent.at(-1)!;
    expect(mail.html).toContain('<img src="https://cdn.test/logo.png"');
    expect(mail.html).not.toContain('<script');
    expect(mail.text).toBe('Hello\n\nMain St Motors\nhtmlmotors.test · (214) 555-0100\nbad\nHtml Motors');
    // saving only the style keeps the HTML; switching to text uses the lines again
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'custom', body: 'Plain [dealership name]' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/signature`)).body.custom_format).toBe('html');
    const text = (await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'custom', body: 'Plain [dealership name]', custom_format: 'text' })).body;
    expect(text.custom_html).toContain('Plain Html Motors');
    expect(text.html_body).toBe(src);
    expect((await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/signature`, { style: 'custom', custom_format: 'rich' })).status).toBe(400);
  });

  it('AI link: custom provider needs a https link, key and model, and strips /chat/completions', async () => {
    expect((await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'custom', apiKey: 'k', model: 'm' })).status).toBe(400);
    const r = await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://api.example.com/v1/chat/completions/', apiKey: 'k', model: 'vendor/model-1' });
    expect(r.body.settings).toEqual({ provider: 'custom', model: 'vendor/model-1', base_url: 'https://api.example.com/v1', has_api_key: true });
    // changing only the model keeps the link and key
    const r2 = await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'custom', model: 'vendor/model-2' });
    expect(r2.body.settings).toMatchObject({ model: 'vendor/model-2', base_url: 'https://api.example.com/v1', has_api_key: true });
    expect((await s.call(s.adminAuth, 'POST', '/api/admin/ai/test')).body.ok).toBe(true);
  });
});

describe('car photos', () => {
  const sharpLib = async () => (await import('sharp')).default;
  async function upload(carId: string, files: { name: string; data: Buffer }[], auth = s.adminAuth) {
    const boundary = '----crmtest';
    const parts = files.map((f) => Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      f.data, Buffer.from('\r\n')]));
    const body = Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
    const r = await s.app.inject({ method: 'POST', url: `/api/cars/${carId}/photos`, payload: body,
      headers: { cookie: auth.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    return { status: r.statusCode, body: r.json() };
  }
  const png = async (w: number, h: number) => (await sharpLib())({ create: { width: w, height: h, channels: 3, background: '#3366cc' } }).png().toBuffer();

  it('first emails get car photos by default: model alone, or the project\'s only car; none after the first email', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
    const civic = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic' })).body.car;
    const up = await upload(civic.id, [{ name: 'a.png', data: await png(50, 40) }]);
    const photoId = up.body.photos[0].id;
    const lead = async (email: string, vehicle: string) => {
      const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email, vehicle } })).json().leadId;
      await settle(s);
      return id;
    };
    // only car in the project: attached even when the lead names no car
    const a = await lead('a@x.com', '');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${a}/drafts`)).body.drafts[0].photo_ids).toEqual([photoId]);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${a}/drafts`)).body.first_photo_ids).toEqual([photoId]);
    // with two cars, "the civic" alone still finds it; an unknown car gets none
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2021, make: 'Toyota', model: 'Camry' });
    const b = await lead('b@x.com', 'the civic');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${b}/drafts`)).body.drafts[0].photo_ids).toEqual([photoId]);
    const c = await lead('c@x.com', 'Ford F-150');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${c}/drafts`)).body.drafts[0].photo_ids).toEqual([]);
    // a car marked not for sale still sends its photos to someone who asked about it
    await s.call(s.adminAuth, 'PATCH', `/api/cars/${civic.id}`, { available: false });
    const e = await lead('e@x.com', 'Honda Civic sedan');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${e}/drafts`)).body.drafts[0].photo_ids).toEqual([photoId]);
    await s.call(s.adminAuth, 'PATCH', `/api/cars/${civic.id}`, { available: true });
    // after the first email, a typed email starts with no photos
    const d = (await s.call(s.adminAuth, 'GET', `/api/leads/${b}/drafts`)).body.drafts[0];
    await s.call(s.adminAuth, 'POST', `/api/drafts/${d.id}/send`);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${b}/drafts`)).body.first_photo_ids).toEqual([]);
  });

  it('never sends another car\'s photos: near-miss models and the only car are not the car they asked about', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
    const car = async (c: object) => {
      const made = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, c)).body.car;
      const up = await upload(made.id, [{ name: 'a.png', data: await png(30, 20) }]);
      return { id: made.id as string, photos: up.body.photos.map((x: any) => x.id) as string[] };
    };
    const lead = async (email: string, vehicle: string, message = '') => {
      const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email, vehicle, message } })).json().leadId;
      await settle(s);
      return id;
    };
    const photosOf = async (id: string) => (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts[0].photo_ids;
    const f150 = await car({ year: 2020, make: 'Ford', model: 'F-150' });
    // the project's only car, but they asked for another one
    expect(await photosOf(await lead('a@x.com', 'Ford F-250'))).toEqual([]);
    expect(await photosOf(await lead('b@x.com', 'f150'))).toEqual(f150.photos);
    const grand = await car({ year: 2021, make: 'Jeep', model: 'Grand Cherokee' });
    expect(await photosOf(await lead('c@x.com', 'Jeep Cherokee'))).toEqual([]);
    expect(await photosOf(await lead('d@x.com', 'grand cherokee'))).toEqual(grand.photos);
    // nothing in the vehicle field: what they wrote decides, not the first car in the list
    await s.call(s.adminAuth, 'PATCH', `/api/cars/${f150.id}`, { available: false });
    const e = await lead('e@x.com', '', 'Hi, is the 2021 Jeep Grand Cherokee still there? Trading in my F-150.');
    expect(await photosOf(e)).toEqual(grand.photos);

    // the user can see every car's photos and swap the set on the draft
    const r = (await s.call(s.adminAuth, 'GET', `/api/leads/${e}/drafts`)).body;
    expect(r.photo_sets.map((x: any) => [x.car_id, x.asked, x.available])).toEqual([[grand.id, true, true], [f150.id, false, false]]);
    expect(r.photo_sets[1].photo_ids).toEqual(f150.photos);
    await s.call(s.adminAuth, 'PATCH', `/api/drafts/${r.drafts[0].id}`, { photo_ids: f150.photos });
    // asking the AI again keeps the chosen photos and tells it which car they show
    s.provider.calls.length = 0;
    const again = (await s.call(s.adminAuth, 'POST', `/api/leads/${e}/drafts`, { photoIds: f150.photos })).body.draft;
    expect(again.photo_ids).toEqual(f150.photos);
    expect(s.provider.calls[0].user).toContain('1 photo of the 2020 Ford F-150');
    // photos from another project are dropped
    const other = await project('Other photos');
    const oc = (await s.call(s.adminAuth, 'POST', `/api/projects/${other.id}/cars`, { make: 'Kia', model: 'Soul' })).body.car;
    const op = (await upload(oc.id, [{ name: 'k.png', data: await png(10, 10) }])).body.photos[0].id;
    expect((await s.call(s.adminAuth, 'POST', `/api/leads/${e}/drafts`, { photoIds: [op, ...grand.photos] })).body.draft.photo_ids).toEqual(grand.photos);
  });

  it('uploads, shrinks, previews, attaches to the first email draft, and stays in its project', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.services.email.poll(p.id);
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
    const civic = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic', trim: 'EX' })).body.car;
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2021, make: 'Toyota', model: 'Camry' });
    const up = await upload(civic.id, [{ name: 'front.png', data: await png(4000, 3000) }, { name: 'side.png', data: await png(800, 600) }]);
    expect(up.status).toBe(200);
    expect(up.body.photos).toHaveLength(2);
    expect(up.body.photos[0]).toMatchObject({ file_name: 'front.jpg', width: 1600, height: 1200, mime: 'image/jpeg' });
    expect((await upload(civic.id, [{ name: 'bad.png', data: Buffer.from('not an image') }])).status).toBe(400);
    const thumb = await s.app.inject({ method: 'GET', url: `/api/car-photos/${up.body.photos[0].id}?size=thumb`, headers: { cookie: s.adminAuth.cookie } });
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    expect((await (await sharpLib())(thumb.rawPayload).metadata()).width).toBe(320);

    const id = (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`,
      payload: { email: 'm@x.com', vehicle: 'Honda Civic 2022', message: 'Pictures?' } })).json().leadId;
    await settle(s);
    expect(s.provider.calls[0].user).toContain('2 photos of the 2022 Honda Civic EX');
    const draft = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/drafts`)).body.drafts[0];
    expect(draft.photo_ids).toEqual(up.body.photos.map((x: any) => x.id));
    // user removes one photo, then sends
    await s.call(s.adminAuth, 'PATCH', `/api/drafts/${draft.id}`, { photo_ids: [draft.photo_ids[1]] });
    await s.call(s.adminAuth, 'POST', `/api/drafts/${draft.id}/send`);
    expect(s.transport.sent[0].attachments!.map((a) => a.filename)).toEqual(['side.jpg']);
    const emails = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails;
    expect(emails[0].attachments[0]).toMatchObject({ filename: 'side.jpg' });

    // another project can't see, attach or open these photos
    const other = await project('Other');
    const u = await user('u@test.com', other.id);
    expect((await s.call(u.auth, 'GET', `/api/car-photos/${up.body.photos[0].id}`)).status).toBe(403);
    expect((await upload(civic.id, [{ name: 'x.png', data: await png(10, 10) }], u.auth)).status).toBe(403);
    const lead2 = (await s.app.inject({ method: 'POST', url: `/api/intake/${other.intake_token}`, payload: { email: 'o@x.com' } })).json().leadId;
    await settle(s);
    await s.call(s.adminAuth, 'PUT', `/api/projects/${other.id}/mailbox`, mailbox);
    const sent = await s.call(u.auth, 'POST', `/api/leads/${lead2}/emails`, { subject: 'Hi', text: 'Hello', photoIds: [up.body.photos[0].id] });
    expect(sent.status).toBe(200);
    expect(s.transport.sent.at(-1)!.attachments).toEqual([]);

    // deleting the car removes its photos
    await s.call(s.adminAuth, 'DELETE', `/api/cars/${civic.id}`);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/car-photos`)).body.photos).toHaveLength(0);
  });

  it('saves project cars in the library with details and photos, and assigns them to other projects', async () => {
    const a = await project('Main St Motors');
    const b = await project('North Lot');
    const civic = (await s.call(s.adminAuth, 'POST', `/api/projects/${a.id}/cars`,
      { year: 2022, make: 'Honda', model: 'Civic', trim: 'EX', price: 21500, stock_number: 'H123', vin: 'VIN1', engine: '2.0L', power_steering: true, air_conditioning: true })).body.car;
    expect(civic).toMatchObject({ power_steering: true, power_brakes: false, disc_brakes: false, air_conditioning: true });
    const up = await upload(civic.id, [{ name: 'front.png', data: await png(60, 40) }, { name: 'side.png', data: await png(60, 40) }]);
    await s.call(s.adminAuth, 'PATCH', `/api/cars/${civic.id}`, { price: 20900, disc_brakes: true });
    await s.call(s.adminAuth, 'DELETE', `/api/car-photos/${up.body.photos[1].id}`);

    let lib = (await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars;
    expect(lib).toHaveLength(1);
    expect(lib[0]).toMatchObject({ make: 'Honda', model: 'Civic', price: '20900.00', stock_number: 'H123', engine: '2.0L', disc_brakes: true, air_conditioning: true });
    expect(InventoryService.fullDetails(lib[0])).toContain('Equipment: Power steering, Disc brakes, A/C');
    expect(lib[0].photos.map((p: any) => p.file_name)).toEqual(['front.jpg']);
    expect(lib[0].projects.map((p: any) => p.project_name)).toEqual(['Main St Motors']);
    const libPhoto = await s.app.inject({ method: 'GET', url: `/api/library-photos/${lib[0].photos[0].id}?size=thumb`, headers: { cookie: s.adminAuth.cookie } });
    expect(libPhoto.statusCode).toBe(200);

    // assign to another project: details and photos come along; assigning twice is skipped
    const r = await s.call(s.adminAuth, 'POST', '/api/library/assign', { projectId: b.id, carIds: [lib[0].id] });
    expect(r.body).toMatchObject({ skipped: 0 });
    expect(r.body.added[0]).toMatchObject({ project_id: b.id, model: 'Civic', price: '20900.00', vin: 'VIN1', power_steering: true, power_brakes: false });
    expect((await s.call(s.adminAuth, 'POST', '/api/library/assign', { projectId: b.id, carIds: [lib[0].id] })).body).toMatchObject({ added: [], skipped: 1 });
    const bPhotos = (await s.call(s.adminAuth, 'GET', `/api/projects/${b.id}/car-photos`)).body.photos;
    expect(bPhotos).toHaveLength(1);
    const bPhoto = await s.app.inject({ method: 'GET', url: `/api/car-photos/${bPhotos[0].id}`, headers: { cookie: s.adminAuth.cookie } });
    expect(bPhoto.statusCode).toBe(200);
    lib = (await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars;
    expect(lib[0].projects.map((p: any) => p.project_name)).toEqual(['Main St Motors', 'North Lot']);

    // editing in one project doesn't change the other project's copy
    await s.call(s.adminAuth, 'PATCH', `/api/cars/${r.body.added[0].id}`, { price: 19900 });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${a.id}/cars`)).body.cars[0].price).toBe('20900.00');

    // a user only sees library cars from their own projects, and can only assign into their projects
    const c = await project('Other');
    const u = await user('u@test.com', c.id);
    expect((await s.call(u.auth, 'GET', '/api/library/cars')).body.cars).toHaveLength(0);
    expect((await s.call(u.auth, 'POST', '/api/library/assign', { projectId: c.id, carIds: [lib[0].id] })).status).toBe(403);
    expect((await s.call(u.auth, 'POST', '/api/library/assign', { projectId: a.id, carIds: [lib[0].id] })).status).toBe(403);
    expect((await s.call(u.auth, 'GET', `/api/library-photos/${lib[0].photos[0].id}`)).status).toBe(403);

    // deleting the car from both projects keeps it in the library, photos too
    await s.call(s.adminAuth, 'DELETE', `/api/cars/${civic.id}`);
    await s.call(s.adminAuth, 'DELETE', `/api/cars/${r.body.added[0].id}`);
    lib = (await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars;
    expect(lib[0]).toMatchObject({ model: 'Civic', projects: [] });
    expect(lib[0].photos).toHaveLength(1);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/library/cars/${lib[0].id}`)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars).toHaveLength(0);
  });

  it('saves cars that existed before the library, once', async () => {
    const p = await project();
    const civic = (await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic' })).body.car;
    await upload(civic.id, [{ name: 'a.png', data: await png(30, 30) }]);
    // pretend it came from before the library
    await s.sql`update cars set library_car_id = null`;
    await s.sql`update car_photos set library_photo_id = null`;
    await s.sql`delete from library_cars`;
    await s.sql`delete from crm_settings where key = 'library_backfilled'`;
    const inv = s.services.inventory;
    expect(await inv.backfillLibrary()).toBe(1);
    const lib = (await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars;
    expect(lib).toHaveLength(1);
    expect(lib[0].photos).toHaveLength(1);
    expect(lib[0].projects[0].car_id).toBe(civic.id);
    await s.call(s.adminAuth, 'DELETE', `/api/library/cars/${lib[0].id}`);
    expect(await inv.backfillLibrary()).toBe(0);
  });

  it('matches the asked-about car only when make and model, or model and year, fit', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: 'Civic' });
    const inv = s.services.inventory;
    expect((await inv.matchCar(p.id, 'honda civic'))?.model).toBe('Civic');
    expect((await inv.matchCar(p.id, '2022 Civic'))?.model).toBe('Civic');
    expect(await inv.matchCar(p.id, 'Honda Accord')).toBeNull();
    expect(await inv.matchCar(p.id, 'Civic')).toBeNull();
  });
});
