import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { setup, settle } from './helpers.js';

type S = Awaited<ReturnType<typeof setup>>;
type Auth = { cookie: string };
let s: S;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

const mailbox = (email: string) => ({
  from_name: 'Sales', email, smtp_host: 'smtp.test', smtp_port: 587, smtp_secure: false, smtp_user: 'u', smtp_pass: 'p',
  imap_host: 'imap.test', imap_port: 993, imap_secure: true, imap_user: 'u', imap_pass: 'p', enabled: true,
});

/** A second workspace, "North", with its own local admin, made by the general admin. */
async function north() {
  const { workspace } = (await s.call(s.adminAuth, 'POST', '/api/workspaces', {
    name: 'North', admin: { name: 'Nora Admin', email: 'nora@test.com', password: 'nora-password-1' },
  })).body;
  return { workspace, nora: await s.login('nora@test.com', 'nora-password-1') };
}

/** A project with one of everything in it. */
async function filled(auth: Auth, name: string) {
  const { project } = (await s.call(auth, 'POST', '/api/projects', { name })).body;
  const p = (await s.call(auth, 'GET', `/api/projects/${project.id}`)).body.project;
  await s.call(auth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox(`${name.toLowerCase()}@test.com`));
  const car = (await s.call(auth, 'POST', `/api/projects/${p.id}/cars`, { year: 2022, make: 'Honda', model: `Civic ${name}` })).body.car;
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).png().toBuffer();
  const photo = await s.services.inventory.addPhoto((await s.services.inventory.get(car.id))!, 'a.png', png);
  await s.call(null, 'POST', p.intake_url.replace('http://localhost:3000', ''), { name: `Lee ${name}`, email: `lee-${name.toLowerCase()}@test.com`, message: 'hi' });
  await s.call(null, 'POST', p.intake_url.replace('http://localhost:3000', ''), { note: 'no contact here' });
  await settle(s);
  const lead = (await s.call(auth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
  const todo = (await s.call(auth, 'POST', `/api/leads/${lead.id}/todos`, { text: 'Call', due_date: '2020-01-01' })).body.todo;
  const note = (await s.call(auth, 'POST', `/api/leads/${lead.id}/notes`, { text: 'note' })).body.event;
  const contact = (await s.call(auth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'Con', email: 'con@test.com' })).body.contact;
  const template = (await s.call(auth, 'GET', `/api/projects/${p.id}/templates`)).body.templates[0];
  const inquiry = (await s.call(auth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries[0];
  const email = (await s.call(auth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hello', text: 'Hi there' })).body.email;
  const scheduled = (await s.call(auth, 'POST', `/api/leads/${lead.id}/scheduled`, { subject: 'Later', text: 'Hi', sendAt: new Date(Date.now() + 3600_000).toISOString() })).body.scheduled;
  const [draft] = await s.sql<{ id: string }[]>`insert into ai_drafts (project_id, lead_id, kind, status, subject, body)
    values (${p.id}, ${lead.id}, 'first', 'ready', 'Draft', 'Body') returning id`;
  const [unmatched] = await s.sql<{ id: string }[]>`insert into emails (project_id, direction, from_addr, to_addrs)
    values (${p.id}, 'in', 'who@test.com', 'x@test.com') returning id`;
  const upload = await s.services.email.addUpload(lead, (await s.sql`select id from users limit 1`)[0].id, 'u.png', png);
  return { p, car, photo, lead, todo, note, contact, template, inquiry, email, scheduled, draft, unmatched, upload };
}

describe('who can manage workspaces', () => {
  it('only the general admin can see, make, rename, open or delete them', async () => {
    const { workspace, nora } = await north();
    for (const [m, url, body] of [
      ['GET', '/api/workspaces'], ['POST', '/api/workspaces', { name: 'X' }], ['PATCH', `/api/workspaces/${workspace.id}`, { name: 'X' }],
      ['POST', `/api/workspaces/${workspace.id}/open`], ['DELETE', `/api/workspaces/${workspace.id}`],
    ] as [string, string, unknown?][]) {
      expect((await s.call(nora, m, url, body)).status, `${m} ${url}`).toBe(403);
      expect((await s.call(null, m, url, body)).status, `${m} ${url}`).toBe(401);
    }
    const me = (await s.call(nora, 'GET', '/api/me')).body;
    expect(me.workspace.name).toBe('North');
    expect(me.workspaces).toEqual([]);
    expect(me.user).toMatchObject({ role: 'admin', general: false });
    expect((await s.call(s.adminAuth, 'GET', '/api/workspaces')).body.workspaces).toMatchObject([
      { name: 'Main', members: 0, projects: 0 }, { name: 'North', members: 1, projects: 0, admins: ['Nora Admin'] }]);
  });

  it('refuses a taken name, and leaves nothing behind when the local admin cannot be made', async () => {
    await north();
    expect((await s.call(s.adminAuth, 'POST', '/api/workspaces', { name: ' north ' })).status).toBe(400);
    const r = await s.call(s.adminAuth, 'POST', '/api/workspaces', { name: 'South', admin: { name: 'N', email: 'nora@test.com', password: 'some-password-1' } });
    expect(r.status).toBe(400);
    expect((await s.call(s.adminAuth, 'GET', '/api/workspaces')).body.workspaces).toHaveLength(2);
  });

  it('deletes only an empty workspace that is not open', async () => {
    const { workspace } = await north();
    expect((await s.call(s.adminAuth, 'DELETE', `/api/workspaces/${workspace.id}`)).status).toBe(400);
    const empty = (await s.call(s.adminAuth, 'POST', '/api/workspaces', { name: 'Empty' })).body.workspace;
    await s.call(s.adminAuth, 'POST', `/api/workspaces/${empty.id}/open`);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/workspaces/${empty.id}`)).status).toBe(400);
    await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/workspaces/${empty.id}`)).status).toBe(200);
  });
});

describe('the project each person was in last', () => {
  const password = 'some-password-1';
  const last = async (auth: Auth) => (await s.call(auth, 'GET', '/api/me')).body.lastProjectId;
  const project = async (auth: Auth, name: string) => (await s.call(auth, 'POST', '/api/projects', { name })).body.project.id as string;

  it('is kept for each user, and is there after the next login', async () => {
    const a = await project(s.adminAuth, 'A'), b = await project(s.adminAuth, 'B'), c = await project(s.adminAuth, 'C');
    for (const n of ['ann', 'ben']) await s.call(s.adminAuth, 'POST', '/api/users', { email: `${n}@test.com`, name: n, password, role: 'user', projectIds: [a, b] });
    const ann = await s.login('ann@test.com', password), ben = await s.login('ben@test.com', password);
    expect(await last(ann)).toBeNull();
    expect((await s.call(ann, 'PUT', '/api/me/last-project', { projectId: b })).status).toBe(200);
    expect((await s.call(ben, 'PUT', '/api/me/last-project', { projectId: a })).status).toBe(200);
    expect((await s.call(ann, 'PUT', '/api/me/last-project', { projectId: c })).status).toBe(403);
    await s.call(ann, 'POST', '/api/auth/logout');
    const again = await s.login('ann@test.com', password);
    expect(await last(again)).toBe(b);
    expect(await last(ben)).toBe(a);
    // taken out of the project, or the project deleted: nothing to go back to
    await s.call(s.adminAuth, 'DELETE', `/api/projects/${b}/members/${(await s.call(again, 'GET', '/api/me')).body.user.id}`);
    expect(await last(again)).toBeNull();
    await s.call(s.adminAuth, 'DELETE', `/api/projects/${a}`);
    expect(await last(ben)).toBeNull();
  });

  it('takes the general admin back to the workspace too', async () => {
    const { workspace, nora } = await north();
    const main = await project(s.adminAuth, 'Main one'), n = await project(nora, 'North one');
    await s.call(s.adminAuth, 'PUT', '/api/me/last-project', { projectId: main });
    expect((await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`, { projectId: main })).status).toBe(403);
    expect((await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`, { projectId: n })).status).toBe(200);
    const again = await s.login('admin@test.com', 'admin-password-1');
    const me = (await s.call(again, 'GET', '/api/me')).body;
    expect(me).toMatchObject({ workspace: { name: 'North' }, lastProjectId: n });
    // opening a workspace without picking a project goes to the one remembered there
    await s.call(again, 'POST', `/api/workspaces/${(await s.services.core.workspaces())[0].id}/open`);
    expect(await last(again)).toBe(main);
  });
});

describe('switching', () => {
  it('shows the general admin one workspace at a time, and new things go into the open one', async () => {
    const { workspace } = await north();
    await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Main project' });
    await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`);
    let me = (await s.call(s.adminAuth, 'GET', '/api/me')).body;
    expect(me.workspace.name).toBe('North');
    expect(me.projects).toEqual([]);
    expect(me.workspaces.map((w: any) => w.name)).toEqual(['Main', 'North']);
    await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'North project' });
    me = (await s.call(s.adminAuth, 'GET', '/api/me')).body;
    expect(me.workspaces.map((w: any) => [w.name, w.projects.map((p: any) => p.name)])).toEqual([['Main', ['Main project']], ['North', ['North project']]]);
    // another login (a phone, say) starts in the workspace used last, and from then on has its own open one
    const phone = await s.login('admin@test.com', 'admin-password-1');
    me = (await s.call(phone, 'GET', '/api/me')).body;
    expect([me.workspace.name, me.projects.map((p: any) => p.name)]).toEqual(['North', ['North project']]);
    await s.call(phone, 'POST', `/api/workspaces/${me.workspaces[0].id}/open`);
    me = (await s.call(phone, 'GET', '/api/me')).body;
    expect([me.workspace.name, me.projects.map((p: any) => p.name)]).toEqual(['Main', ['Main project']]);
    expect((await s.call(s.adminAuth, 'GET', '/api/me')).body.workspace.name).toBe('North');
  });

  it('stops a tab that still shows another workspace from working in the wrong one', async () => {
    const { workspace, nora } = await north();
    const main = (await s.call(s.adminAuth, 'GET', '/api/me')).body.workspace.id;
    await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`);
    const as = (auth: Auth, showing: string, method: 'GET' | 'POST', url: string, payload?: object) =>
      s.app.inject({ method, url, payload, headers: { cookie: auth.cookie, 'x-workspace': showing } });
    const r = await as(s.adminAuth, main, 'POST', '/api/projects', { name: 'Oops' });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('workspace_changed');
    expect((await as(s.adminAuth, workspace.id, 'GET', '/api/projects')).json().projects).toEqual([]);
    expect((await as(s.adminAuth, main, 'POST', `/api/workspaces/${main}/open`)).statusCode).toBe(200);
    // the header means nothing for anyone else: it can't be used to get into another workspace
    expect((await as(nora, main, 'GET', '/api/me')).json().workspace.name).toBe('North');
  });
});

describe('nothing crosses between workspaces', () => {
  it('a local admin gets nothing from another workspace, by any address', async () => {
    const { nora } = await north();
    const x = await filled(s.adminAuth, 'Mainco');
    const own = await filled(nora, 'Northco');
    const main = (await s.call(s.adminAuth, 'GET', '/api/me')).body.workspace.id;
    const uma = await s.services.core.createUser({ email: 'uma@test.com', name: 'Uma', password: 'user-password-1', role: 'user', workspaceId: main });
    const basic = (await s.call(s.adminAuth, 'GET', '/api/basic-templates')).body.templates[0];
    const lib = (await s.call(s.adminAuth, 'GET', '/api/library/cars')).body.cars[0];
    const before = JSON.stringify(await snapshot());
    const P = `/api/projects/${x.p.id}`, L = `/api/leads/${x.lead.id}`;
    const tries: [string, string, unknown?][] = [
      ['GET', P], ['PATCH', P, { name: 'x' }], ['DELETE', P],
      ['PUT', `${P}/members/${own.p.id}`, {}], ['DELETE', `${P}/members/${uma.id}`],
      ['GET', `${P}/mailbox`], ['PUT', `${P}/mailbox`, mailbox('h@test.com')], ['POST', `${P}/mailbox/test`], ['POST', `${P}/mailbox/check`],
      ['GET', `${P}/unmatched-emails`], ['GET', `${P}/inquiries?view=all`], ['GET', `${P}/weather`], ['GET', `${P}/closest-airport`],
      ['GET', `${P}/templates`], ['POST', `${P}/templates`, { name: 'x', body: 'x' }], ['POST', `${P}/templates/restore-defaults`],
      ['GET', `${P}/policies`], ['PUT', `${P}/policies`, { shipping: 'x' }], ['GET', `${P}/signature`],
      ['PUT', `${P}/signature`, { style: 'simple' }], ['POST', `${P}/signature/preview`, { style: 'simple' }],
      ['GET', `${P}/ai-guide`], ['PUT', `${P}/ai-guide`, { guide: 'x' }],
      ['GET', `${P}/cars`], ['POST', `${P}/cars`, { make: 'x' }], ['GET', `${P}/car-photos`],
      ['GET', `${P}/contacts`], ['POST', `${P}/contacts`, { first_name: 'x' }], ['GET', `${P}/contacts/match?email=con@test.com`],
      ['PATCH', `/api/contacts/${x.contact.id}`, { comment: 'x' }], ['DELETE', `/api/contacts/${x.contact.id}`],
      ['PATCH', `/api/cars/${x.car.id}`, { make: 'x' }], ['DELETE', `/api/cars/${x.car.id}`],
      ['GET', `/api/car-photos/${x.photo.id}`], ['DELETE', `/api/car-photos/${x.photo.id}`],
      ['GET', `/api/library-photos/${x.photo.library_photo_id}`], ['DELETE', `/api/library/cars/${lib.id}`],
      ['POST', '/api/library/assign', { projectId: own.p.id, carIds: [lib.id] }],
      ['POST', '/api/library/assign', { projectId: x.p.id, carIds: [own.car.library_car_id] }],
      ['PATCH', `/api/templates/${x.template.id}`, { body: 'x' }], ['DELETE', `/api/templates/${x.template.id}`],
      ['PATCH', `/api/templates/${basic.id}`, { body: 'x' }], ['DELETE', `/api/templates/${basic.id}`],
      ['POST', '/api/leads', { projectId: x.p.id, channel: 'call', first_name: 'x', phone: '5125550100' }],
      ['GET', L], ['PATCH', L, { status: 'lost' }], ['DELETE', L], ['POST', `${L}/notes`, { text: 'x' }],
      ['PATCH', `${L}/notes/${x.note.id}`, { text: 'x' }], ['POST', `${L}/todos`, { text: 'x' }],
      ['PATCH', `/api/todos/${x.todo.id}`, { done: true }], ['DELETE', `/api/todos/${x.todo.id}`],
      ['GET', `${L}/emails`], ['POST', `${L}/emails`, { subject: 'x', text: 'x' }], ['DELETE', `${L}/emails`],
      ['PATCH', `${L}/conversation`, { starred: true }], ['GET', `${L}/scheduled`],
      ['POST', `${L}/scheduled`, { subject: 'x', text: 'x', sendAt: new Date(Date.now() + 3600_000).toISOString() }],
      ['DELETE', `/api/scheduled/${x.scheduled.id}`], ['DELETE', `/api/emails/${x.email.id}`], ['GET', `/api/uploads/${x.upload.id}`],
      ['POST', `/api/emails/${x.unmatched.id}/lead`, { first_name: 'x' }], ['POST', `/api/emails/${x.unmatched.id}/not-a-lead`],
      ['POST', `/api/inquiries/${x.inquiry.id}/lead`, { phone: '5125550100' }], ['POST', `/api/inquiries/${x.inquiry.id}/dismiss`],
      ['GET', `${L}/drafts`], ['POST', `${L}/drafts`, {}], ['POST', `${L}/fill-template`, { templateId: x.template.id }],
      ['POST', `/api/leads/${own.lead.id}/fill-template`, { templateId: x.template.id }],
      ['PATCH', `/api/drafts/${x.draft.id}`, { body: 'x' }], ['POST', `/api/drafts/${x.draft.id}/send`, {}], ['DELETE', `/api/drafts/${x.draft.id}`],
      ['POST', '/api/drafts/queue/refresh', { projectId: x.p.id }],
      ['PATCH', `/api/users/${uma.id}`, { password: 'taken-over-123' }], ['DELETE', `/api/users/${uma.id}`],
      ['PATCH', `/api/users/${s.admin.id}`, { password: 'taken-over-123' }], ['DELETE', `/api/users/${s.admin.id}`],
      ['PUT', `/api/projects/${own.p.id}/members/${uma.id}`, {}],
      ['POST', '/api/users', { email: 'z@test.com', name: 'Z', password: 'some-password-1', role: 'user', projectIds: [x.p.id] }],
    ];
    for (const [m, url, body] of tries) {
      const r = await s.app.inject({ method: m as any, url, payload: body as any, headers: { cookie: nora.cookie } });
      expect([403, 404], `${m} ${url} gave ${r.statusCode}`).toContain(r.statusCode);
    }
    expect(JSON.stringify(await snapshot())).toBe(before);

    // the lists and counts hold only their own workspace
    for (const url of ['/api/me', '/api/projects', '/api/leads', `/api/leads?projectId=${x.p.id}`, '/api/attention', '/api/drafts/queue',
      `/api/drafts/queue?projectId=${x.p.id}`, '/api/library/cars', '/api/users', '/api/admin/metrics?days=all', '/api/admin/metrics/email?days=all', '/api/admin/metrics/phone?days=all', '/api/basic-templates']) {
      const text = JSON.stringify((await s.call(nora, 'GET', url)).body);
      for (const bad of ['Mainco', x.p.id, x.lead.id, uma.id, basic.id, s.admin.email]) expect(text.includes(bad), `${url} has ${bad}`).toBe(false);
    }
    // and the general admin in Main sees nothing of North
    for (const url of ['/api/projects', '/api/leads', '/api/attention', '/api/drafts/queue', '/api/library/cars', '/api/users', '/api/admin/metrics?days=all']) {
      const text = JSON.stringify((await s.call(s.adminAuth, 'GET', url)).body);
      expect(text.includes(x.p.id) || url === '/api/users', url).toBe(true);
      for (const bad of ['Northco', own.p.id, 'nora@test.com']) expect(text.includes(bad), `${url} has ${bad}`).toBe(false);
    }
  });

  /** Everything a request could change, to prove the refused ones changed nothing. */
  async function snapshot() {
    const out: Record<string, unknown> = {};
    for (const t of ['projects', 'project_members', 'users', 'leads', 'lead_events', 'lead_todos', 'emails', 'scheduled_emails', 'ai_drafts',
      'templates', 'cars', 'car_photos', 'library_cars', 'library_car_photos', 'contacts', 'inquiries', 'project_mailboxes',
      'project_policies', 'project_signatures', 'project_ai_guides']) {
      out[t] = await s.sql`select * from ${s.sql(t)} order by 1, 2`;
    }
    return out;
  }

  it('keeps AI settings, instructions, search settings and default templates apart', async () => {
    const { nora } = await north();
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'openai', model: 'main-model', apiKey: 'main-key' });
    await s.call(s.adminAuth, 'PUT', '/api/ai/global-instructions', { instructions: 'Main rules' });
    await s.call(s.adminAuth, 'PUT', '/api/admin/assistant', { backend: 'brave', apiKey: 'k' });
    expect((await s.call(nora, 'GET', '/api/admin/ai')).body.settings).toMatchObject({ provider: 'claude', has_api_key: false });
    expect((await s.call(nora, 'GET', '/api/ai/global-instructions')).body.instructions).toBe('');
    expect((await s.call(nora, 'GET', '/api/admin/assistant')).body.settings).toEqual({ backend: 'duckduckgo', has_api_key: false });

    const mine = (await s.call(nora, 'GET', '/api/basic-templates')).body.templates;
    const mains = (await s.call(s.adminAuth, 'GET', '/api/basic-templates')).body.templates;
    // a new workspace starts with the same standard templates, as its own copies
    expect(mine.map((t: any) => [t.name, t.subject, t.body])).toEqual(mains.map((t: any) => [t.name, t.subject, t.body]));
    await s.call(nora, 'PATCH', `/api/templates/${mine[0].id}`, { body: 'North words' });
    const own = await filled(nora, 'Northco');
    const x = await filled(s.adminAuth, 'Mainco');
    const bodies = async (auth: Auth, id: string) => (await s.call(auth, 'GET', `/api/projects/${id}/templates`)).body.templates.map((t: any) => t.body);
    expect(await bodies(nora, own.p.id)).toContain('North words');
    expect(await bodies(nora, own.p.id)).toHaveLength(3);
    expect(await bodies(s.adminAuth, x.p.id)).not.toContain('North words');
    expect(await bodies(s.adminAuth, x.p.id)).toHaveLength(3);
  });

  it('writes background drafts with the AI key and rules of the lead\'s own workspace', async () => {
    const { nora } = await north();
    await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'openai', model: 'm', apiKey: 'main-key' });
    await s.call(s.adminAuth, 'PUT', '/api/ai/global-instructions', { instructions: 'Main rules' });
    // North has no key: a new lead there must not be drafted on Main's
    await filled(nora, 'Northco');
    expect(s.provider.calls).toHaveLength(0);
    await s.call(nora, 'PUT', '/api/admin/ai', { provider: 'openai', model: 'm', apiKey: 'north-key' });
    await s.call(nora, 'PUT', '/api/ai/global-instructions', { instructions: 'North rules' });
    await filled(nora, 'Second');
    expect(s.provider.calls).toHaveLength(1);
    expect(s.provider.calls[0].user).toContain('North rules');
    expect(s.provider.calls[0].user).not.toContain('Main rules');
  });

  it('the AI helper reads only the open workspace, and chats stay in theirs', async () => {
    const { workspace } = await north();
    const x = await filled(s.adminAuth, 'Mainco');
    const { CrmTools } = await import('../modules/assistant/crm-tools.js');
    const tools = new CrmTools(s.services.core, s.services.leads, s.services.email);
    const who = async () => (await s.services.core.userForToken(s.adminAuth.cookie.split('=')[1]))!;
    expect(await tools.run(await who(), 'crm_lead_details', { lead_id: x.lead.id })).toContain('Lee');
    const chat = (await s.call(s.adminAuth, 'POST', '/api/assistant/chats', { title: 'About Main' })).body.chat;

    await s.call(s.adminAuth, 'POST', `/api/workspaces/${workspace.id}/open`);
    const inNorth = await who();
    expect(await tools.run(inNorth, 'crm_lead_details', { lead_id: x.lead.id })).toBe('Lead not found.');
    expect(await tools.run(inNorth, 'crm_find_leads', {})).toBe('No leads found.');
    for (const t of ['crm_metrics', 'crm_needs_attention']) expect(await tools.run(inNorth, t, {})).not.toContain('Mainco');
    expect((await s.call(s.adminAuth, 'GET', '/api/assistant/chats')).body.chats).toEqual([]);
    expect((await s.call(s.adminAuth, 'GET', `/api/assistant/chats/${chat.id}/messages`)).status).toBe(404);
  });
});

describe('members', () => {
  it('a local admin runs their own team; the general admin is not listed and cannot be turned off', async () => {
    const { nora } = await north();
    const { project } = (await s.call(nora, 'POST', '/api/projects', { name: 'Northco' })).body;
    const { user } = (await s.call(nora, 'POST', '/api/users', { email: 'ned@test.com', name: 'Ned', password: 'some-password-1', role: 'user', projectIds: [project.id] })).body;
    expect((await s.call(nora, 'GET', '/api/users')).body.users.map((u: any) => u.name)).toEqual(['Ned', 'Nora Admin']);
    const ned = await s.login('ned@test.com', 'some-password-1');
    expect((await s.call(ned, 'GET', '/api/me')).body.projects.map((p: any) => p.name)).toEqual(['Northco']);
    expect((await s.call(nora, 'DELETE', `/api/users/${user.id}`)).status).toBe(200);
    for (const patch of [{ active: false }, { role: 'user' }]) {
      expect((await s.call(s.adminAuth, 'PATCH', `/api/users/${s.admin.id}`, patch)).status).toBe(400);
    }
    expect((await s.call(s.adminAuth, 'PATCH', `/api/users/${s.admin.id}`, { title: 'Owner' })).status).toBe(200);
    // no way to become or make a general admin
    await s.call(nora, 'POST', '/api/users', { email: 'g@test.com', name: 'G', password: 'some-password-1', role: 'admin', general: true });
    expect((await s.sql`select count(*)::int as n from users where general`)[0].n).toBe(1);
  });
});
