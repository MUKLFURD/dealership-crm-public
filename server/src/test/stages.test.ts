import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, settle } from './helpers.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

const mailbox = {
  from_name: 'Sales', email: 'sales@dealer.test', smtp_host: 'smtp.test', smtp_port: 587, smtp_secure: false,
  smtp_user: 'u', smtp_pass: 'p', imap_host: 'imap.test', imap_port: 993, imap_secure: true, imap_user: 'u', imap_pass: 'p',
};

async function projectWithLead(name = 'One', email = 'a@x.com') {
  const p = (await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address: '1 Main St' })).body.project;
  await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
  await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email, first_name: 'Ann' } });
  await settle(s);
  const lead = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads.find((l: any) => l.email === email);
  return { p, lead };
}

describe('stages, sold dates and phone', () => {
  it('uses the new stages and keeps sold dates as plain dates', async () => {
    const { lead } = await projectWithLead();
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'appointment' })).status).toBe(400);
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'deal' })).body.lead.status).toBe('deal');
    const r = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'sold', pickup_date: '2026-12-24', delivery_date: '2026-12-26', answered_phone: true });
    expect(r.body.lead).toMatchObject({ status: 'sold', pickup_date: '2026-12-24', delivery_date: '2026-12-26' });
    expect(r.body.lead.answered_phone_at).toBeTruthy();
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { pickup_date: '24/12/2026' })).status).toBe(400);
    const cleared = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { pickup_date: '', answered_phone: false });
    expect(cleared.body.lead).toMatchObject({ pickup_date: null, answered_phone_at: null, delivery_date: '2026-12-26' });
    const kinds = (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body.timeline.map((e: any) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['phone_answered', 'pickup_date', 'delivery_date']));
  });
});

describe('notes typed in the leads list', () => {
  it('saves the comment and the five follow-up day notes, and lists them', async () => {
    const { p, lead } = await projectWithLead();
    expect(lead).toMatchObject({ comment: '', day1_note: '', day2_note: '', day3_note: '', day4_note: '', day5_note: '' });
    const r = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { comment: 'Trade-in Civic', day1_note: 'Left VM' });
    expect(r.body.lead).toMatchObject({ comment: 'Trade-in Civic', day1_note: 'Left VM', day2_note: '' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { day2_note: 'Texted', day1_note: '' });
    const listed = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    expect(listed).toMatchObject({ comment: 'Trade-in Civic', day1_note: '', day2_note: 'Texted', day3_note: '' });
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { day3_note: 'x'.repeat(2001) })).status).toBe(400);
    const dated = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    expect(dated.day1_note_at).toBeNull(); // emptied
    expect(dated.day2_note_at).toBeTruthy();
    expect(dated.day3_note_at).toBeNull(); // never written
    const again = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { day2_note: 'Texted', comment: 'x' });
    expect(again.body.lead.day2_note_at).toBe(dated.day2_note_at); // unchanged text keeps its date
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { day4_note: 'Called again', day5_note: 'Sent offer' });
    const later = (await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { day5_note: '' })).body.lead;
    expect(later).toMatchObject({ day2_note: 'Texted', day4_note: 'Called again', day5_note: '', day5_note_at: null });
    expect(later.day4_note_at).toBeTruthy();
  });

  it('asks why before a lead is marked as lost, and keeps the answer as a comment', async () => {
    const { lead } = await projectWithLead('Why lost', 'why@x.com');
    const patch = (body: object) => s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, body);
    const read = async () => (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body;
    for (const body of [{ status: 'lost' }, { status: 'lost', lost_reason: '  ' }]) expect((await patch(body)).status).toBe(400);
    expect((await read()).lead.status).toBe(lead.status);
    expect((await patch({ status: 'lost', lost_reason: ' Bought from another dealer ' })).body.lead.status).toBe('lost');
    // a lead that is already lost isn't asked again
    expect((await patch({ status: 'lost', first_name: 'Ann' })).status).toBe(200);
    const notes = (await read()).timeline.filter((e: any) => e.kind === 'note');
    expect(notes.map((e: any) => e.body.text)).toEqual(["Why it's lost: Bought from another dealer"]);
  });

  it('lists only leads still in work when asked, and lets the name be changed', async () => {
    const { p, lead } = await projectWithLead('One', 'a@x.com');
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'b@x.com', first_name: 'Bo' } });
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'c@x.com', first_name: 'Cy' } });
    await settle(s);
    const all = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads;
    const byEmail = (e: string) => all.find((l: any) => l.email === e).id;
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${byEmail('b@x.com')}`, { status: 'sold' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${byEmail('c@x.com')}`, { status: 'lost', lost_reason: 'Bought elsewhere' });
    // In work: everything but lost, in a fixed order (newest lead first) that edits don't change
    const open = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&open=true&order=created`)).body;
    expect(open.leads.map((l: any) => l.email)).toEqual(['b@x.com', 'a@x.com']);
    expect(open.total).toBe(2);
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { comment: 'still here' });
    expect((await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&open=true&order=created`)).body.leads.map((l: any) => l.email)).toEqual(['b@x.com', 'a@x.com']);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&status=lost`)).body.leads.map((l: any) => l.email)).toEqual(['c@x.com']);
    const renamed = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { first_name: 'Anna', last_name: 'Berg' });
    expect(renamed.body.lead).toMatchObject({ first_name: 'Anna', last_name: 'Berg' });
  });

  it('lists ongoing deals first, then potential, then the rest, newest first in each', async () => {
    const { p } = await projectWithLead('One', 'a@x.com');
    for (const e of ['b@x.com', 'c@x.com', 'd@x.com', 'e@x.com']) await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: e, first_name: 'X' } });
    await settle(s);
    const all = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads;
    const id = (e: string) => all.find((l: any) => l.email === e).id;
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id('a@x.com')}`, { status: 'deal' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id('b@x.com')}`, { status: 'potential' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id('d@x.com')}`, { status: 'potential' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id('c@x.com')}`, { status: 'working' });
    const list = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&open=true&order=created`)).body.leads;
    expect(list.map((l: any) => l.email)).toEqual(['a@x.com', 'd@x.com', 'b@x.com', 'e@x.com', 'c@x.com']);
  });

  it('keeps rows where a user dragged them, for that user only, with new leads and deals still on top', async () => {
    const { p } = await projectWithLead('One', 'a@x.com');
    const { lead: elsewhere } = await projectWithLead('Two', 'z@x.com');
    const add = async (e: string) => { await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: `${e}@x.com`, first_name: 'X' } }); await settle(s); };
    for (const e of ['b', 'c', 'd', 'e', 'f']) await add(e);
    const list = async (as = s.adminAuth) => (await s.call(as, 'GET', `/api/leads?projectId=${p.id}&order=created`)).body.leads as any[];
    const order = async (as = s.adminAuth) => (await list(as)).map((l) => l.email[0]).join('');
    const ids = Object.fromEntries((await list()).map((l) => [l.email[0], l.id]));
    const move = (e: string, side: string, to: string) => s.call(s.adminAuth, 'PUT', `/api/leads/${ids[e]}/place`, { id: ids[to], side });
    expect(await order()).toBe('fedcba');

    // any sequence of moves gives the order the user sees
    let want = 'fedcba', seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 60; i++) {
      const e = want[rand(6)], rest = want.replace(e, ''), to = rest[rand(5)], side = rand(100) < 50 ? 'above' : 'below';
      expect((await move(e, side, to)).status).toBe(200);
      want = rest.replace(to, side === 'above' ? e + to : to + e);
      expect(await order()).toBe(want);
    }

    // another user keeps the automatic order
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'U', password: 'user-password-1', role: 'user', projectIds: [p.id] });
    expect(await order(await s.login('u@test.com', 'user-password-1'))).toBe('fedcba');
    expect((await s.call(s.adminAuth, 'DELETE', `/api/leads/places?projectId=${p.id}`)).status).toBe(200);
    expect(await order()).toBe('fedcba');

    await move('b', 'above', 'e');
    expect(await order()).toBe('fbedca');
    expect((await list()).filter((l) => l.placed).map((l) => l.email[0])).toEqual(['b']);
    await add('g');
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${ids.b}`, { status: 'working' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${ids.a}`, { status: 'deal' });
    expect(await order()).toBe('agfbedc');
    // a moved lead that becomes a deal goes on top like any other
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${ids.b}`, { status: 'deal' });
    expect(await order()).toBe('bagfedc');
    // and one that asks again too
    await move('c', 'below', 'f');
    expect(await order()).toBe('bagfced');
    await add('c');
    expect((await list()).findIndex((l) => l.email === 'c@x.com')).toBe(2);

    expect((await s.call(s.adminAuth, 'PUT', `/api/leads/${ids.c}/place`, { id: elsewhere.id, side: 'above' })).status).toBe(400);
    expect((await move('c', 'above', 'c')).status).toBe(400);
  });

  it('keeps leads-table column widths per user and project', async () => {
    const { p } = await projectWithLead('One', 'a@x.com');
    const { p: q } = await projectWithLead('Two', 'b@x.com');
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/columns?projectId=${p.id}`)).body.widths).toEqual({});
    await s.call(s.adminAuth, 'PUT', '/api/leads/columns', { projectId: p.id, widths: { name: 200, message: 300 } });
    await s.call(s.adminAuth, 'PUT', '/api/leads/columns', { projectId: p.id, widths: { name: 210, message: 300 } });
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/columns?projectId=${p.id}`)).body.widths).toEqual({ name: 210, message: 300 });
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/columns?projectId=${q.id}`)).body.widths).toEqual({});
    expect((await s.call(s.adminAuth, 'PUT', '/api/leads/columns', { projectId: p.id, widths: { name: -5 } })).status).toBe(400);
  });

  it('brings a returning lead to the top, marked, keeping its notes, until dismissed or emailed', async () => {
    const { p, lead } = await projectWithLead('One', 'a@x.com');
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'b@x.com', first_name: 'Bo' } });
    await settle(s);
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'sold', comment: 'Bought the F-150', day1_note: 'Called' });
    const list = async () => (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&open=true&order=created`)).body.leads;
    expect((await list()).map((l: any) => l.email)).toEqual(['b@x.com', 'a@x.com']);
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'a@x.com', first_name: 'Ann', message: 'Back for a second car' } });
    await settle(s);
    const back = await list();
    expect(back.map((l: any) => l.email)).toEqual(['a@x.com', 'b@x.com']);
    expect(back[0]).toMatchObject({ status: 'sold', comment: 'Bought the F-150', day1_note: 'Called', message: 'Back for a second car' });
    expect(back[0].returned_at).toBeTruthy();
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { returning: false });
    expect((await list()).map((l: any) => l.email)).toEqual(['b@x.com', 'a@x.com']);
    // a new request again, then an email to them clears the mark
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: 'a@x.com', first_name: 'Ann' } });
    await settle(s);
    expect((await list())[0].returned_at).toBeTruthy();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    expect((await list()).map((l: any) => l.email)).toEqual(['b@x.com', 'a@x.com']);
    expect((await list())[1].returned_at).toBeNull();
  });

  it('lists the newest comment from the lead page', async () => {
    const { p, lead } = await projectWithLead();
    const list = async () => (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    expect((await list()).last_comment).toBeNull();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/notes`, { text: 'First call, no answer' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/notes`, { text: 'Called back, wants Saturday' });
    const c = (await list()).last_comment;
    expect(c).toMatchObject({ text: 'Called back, wants Saturday' });
    expect(c.at).toBeTruthy();
    expect(c.by).toBeTruthy();
    const edited = await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}/notes/${c.id}`, { text: 'Called back, wants Sunday' });
    expect(edited.status).toBe(200);
    expect((await list()).last_comment).toMatchObject({ id: c.id, text: 'Called back, wants Sunday' });
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}/notes/999999`, { text: 'x' })).status).toBe(404);
  });

  it('adds a comment typed in the list to the lead timeline, and the list shows the newest one', async () => {
    const { p, lead } = await projectWithLead();
    const list = async () => (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/notes`, { text: 'From the lead page' });
    expect((await list()).last_comment).toMatchObject({ text: 'From the lead page' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { comment: 'From the list' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { comment: 'From the list' }); // same text again adds nothing
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { comment: '  ' }); // empty adds nothing
    expect((await list()).last_comment).toMatchObject({ text: 'From the list' });
    const notes = (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body.timeline.filter((e: any) => e.kind === 'note').map((e: any) => e.body.text);
    expect(notes.sort()).toEqual(['From the lead page', 'From the list']);
  });

  it('ticks Sent on the first email, lets users change it, and lets them correct the message', async () => {
    const { p, lead } = await projectWithLead();
    expect(lead.email_sent_at).toBeNull();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    const after = async () => (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    expect((await after()).email_sent_at).toBeTruthy();
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { email_sent: false })).body.lead.email_sent_at).toBeNull();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Again', text: 'Second' });
    expect((await after()).email_sent_at).toBeNull();
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { email_sent: true })).body.lead.email_sent_at).toBeTruthy();
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { message_edit: 'Wants the red one' });
    expect((await after()).message).toBe('Wants the red one');
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { message_edit: null });
    expect((await after()).message_edit).toBeNull();
  });
});

describe('open tracking', () => {
  it('puts its own tracking image in every email, and records the first open of each', async () => {
    const { lead } = await projectWithLead();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello <Ann>\nSee you' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Again', text: 'Second' });
    const [first, second] = s.transport.sent;
    // a copy in the project's own mailbox, without the tracking image: staff opening it is not the customer opening it
    expect(first.bcc).toBeUndefined();
    expect(s.transport.copies).toMatchObject([{ to: 'sales@dealer.test', messageId: '<out-1@crm.test>', mail: { to: first.to, subject: 'Hi' } },
      { to: 'sales@dealer.test', messageId: '<out-2@crm.test>', mail: { subject: 'Again' } }]);
    expect(s.transport.copies[1].mail.html).not.toContain('/api/o/');
    expect(s.transport.copies[0].mail.html).toContain('Hello &lt;Ann&gt;<br>See you');
    expect(s.transport.copies[0].mail.html).not.toContain('/api/o/');
    expect(second.bcc).toBeUndefined();
    expect(first.text.startsWith('Hello <Ann>\nSee you\n\n')).toBe(true); // then the signature
    expect(first.html).toContain('Hello &lt;Ann&gt;<br>See you');
    const src = first.html!.match(/src="([^"]+)"/)![1];
    expect(src).toMatch(/^http:\/\/localhost:3000\/api\/o\/[A-Za-z0-9_-]+\.gif$/);
    const src2 = second.html!.match(/src="([^"]+\/api\/o\/[^"]+)"/)![1];
    expect(src2).not.toBe(src);

    // the conversation tells an unopened email from one that is not tracked, and keeps the token to itself
    const emails = async () => (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}/emails`)).body.emails;
    expect(await emails()).toMatchObject([{ subject: 'Hi', tracked: true, opened_at: null }, { subject: 'Again', tracked: true, opened_at: null }]);
    expect((await emails())[0]).not.toHaveProperty('open_token');

    const path = new URL(src).pathname;
    const img = await s.app.inject({ method: 'GET', url: path });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/gif');
    await s.app.inject({ method: 'GET', url: path }); // a second open changes nothing on the lead
    const detail = (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body;
    expect(detail.lead.email_opened_at).toBeTruthy();
    expect(detail.timeline.filter((e: any) => e.kind === 'email_opened')).toHaveLength(1);
    expect((await emails()).map((e: any) => !!e.opened_at)).toEqual([true, false]);
    expect(detail.timeline.find((e: any) => e.kind === 'email_opened').body.emailId).toBe((await emails())[0].id);
    // the Mail list shows it for the email in the row: the latest one, not opened yet
    const inMail = async () => (await s.call(s.adminAuth, 'GET', `/api/projects/${lead.project_id}/mail?view=sent`)).body.threads[0];
    expect(await inMail()).toMatchObject({ subject: 'Again', direction: 'out', tracked: true, opened_at: null });
    // opening the second one is its own entry; the lead keeps its first open
    await s.app.inject({ method: 'GET', url: new URL(src2).pathname });
    expect((await emails()).map((e: any) => !!e.opened_at)).toEqual([true, true]);
    const later = (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body;
    expect(later.lead.email_opened_at).toBe(detail.lead.email_opened_at);
    expect(later.timeline.filter((e: any) => e.kind === 'email_opened').map((e: any) => e.body.emailId)).toEqual((await emails()).map((e: any) => e.id));
    expect((await inMail()).opened_at).toBe((await emails())[1].opened_at);
    // an email without the image is told apart from an unopened one
    await s.sql`update emails set open_token = null, opened_at = null where subject = 'Again'`;
    expect((await emails())[1]).toMatchObject({ tracked: false, opened_at: null });
    // unknown tokens still get the image and change nothing
    expect((await s.app.inject({ method: 'GET', url: '/api/o/notarealtoken123.gif' })).statusCode).toBe(200);
  });
});

describe('admin metrics and needs attention', () => {
  it('counts per project and lists pick-ups, deliveries and deals; users see their own projects', async () => {
    const a = await projectWithLead('One', 'a@x.com');
    await s.app.inject({ method: 'POST', url: `/api/intake/${a.p.intake_token}`, payload: { email: 'b@x.com' } });
    const b = await projectWithLead('Two', 'c@x.com');
    await s.call(s.adminAuth, 'POST', `/api/leads/${a.lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    await s.app.inject({ method: 'GET', url: new URL(s.transport.sent[0].html!.match(/src="([^"]+)"/)![1]).pathname });

    const { today, tomorrow } = (await s.call(s.adminAuth, 'GET', '/api/attention')).body;
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${a.lead.id}`, { status: 'sold', pickup_date: tomorrow, delivery_date: today, answered_phone: true });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${b.lead.id}`, { status: 'deal' });

    const m = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=30')).body.metrics;
    expect(m.find((x: any) => x.project_id === a.p.id)).toMatchObject({ received: 2, reached: 1, answered_phone: 1, sold: 1 });
    expect(m.find((x: any) => x.project_id === b.p.id)).toMatchObject({ received: 1, reached: 0, deal: 1 });
    // Today (since midnight US Eastern) and Last 24 hours leave out a lead from 2 days ago
    await s.sql`update leads set created_at = now() - interval '2 days' where id = ${b.lead.id}`;
    for (const period of ['today', '1']) {
      const r = (await s.call(s.adminAuth, 'GET', `/api/admin/metrics?days=${period}`)).body.metrics;
      expect(r.find((x: any) => x.project_id === a.p.id)).toMatchObject({ received: 2 });
      expect(r.find((x: any) => x.project_id === b.p.id)).toBeUndefined();
    }
    expect((await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=7')).body.metrics.find((x: any) => x.project_id === b.p.id)).toMatchObject({ received: 1 });
    // Last 72 hours keeps the lead from 2 days ago and leaves it out at 4 days
    expect((await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=3')).body.metrics.find((x: any) => x.project_id === b.p.id)).toMatchObject({ received: 1 });
    await s.sql`update leads set created_at = now() - interval '4 days' where id = ${b.lead.id}`;
    expect((await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=3')).body.metrics.find((x: any) => x.project_id === b.p.id)).toBeUndefined();

    const att = (await s.call(s.adminAuth, 'GET', '/api/attention')).body;
    expect(att.pickups.map((l: any) => l.id)).toEqual([a.lead.id]);
    expect(att.pickups[0].pickup_date).toBe(tomorrow);
    expect(att.deliveries.map((l: any) => l.id)).toEqual([a.lead.id]);
    expect(att.deals.map((l: any) => l.id)).toEqual([b.lead.id]);
    expect(att.deals[0].last_event.kind).toBe('status');

    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [a.p.id] });
    const u = await s.login('u@test.com', 'user-password-1');
    // a user gets the same lists for their own projects only (project Two's deal and to-do stay hidden)
    for (const id of [a.lead.id, b.lead.id]) await s.call(s.adminAuth, 'POST', `/api/leads/${id}/todos`, { text: 'Call', due_date: today });
    expect((await s.call(s.adminAuth, 'GET', '/api/attention')).body.todosDue).toHaveLength(2);
    const mine = (await s.call(u, 'GET', '/api/attention')).body;
    expect(mine.pickups.map((l: any) => l.id)).toEqual([a.lead.id]);
    expect(mine.deliveries.map((l: any) => l.id)).toEqual([a.lead.id]);
    expect(mine.todosDue.map((t: any) => t.id)).toEqual([a.lead.id]);
    expect(mine.deals).toEqual([]);
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${b.lead.id}`, { status: 'sold' });
    expect((await s.call(s.adminAuth, 'GET', '/api/attention')).body.soldNoDate).toHaveLength(1);
    expect((await s.call(u, 'GET', '/api/attention')).body.soldNoDate).toEqual([]);
    // someone in no project gets empty lists; signed out gets nothing
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'none@test.com', name: 'n', password: 'user-password-1', role: 'user' });
    const none = (await s.call(await s.login('none@test.com', 'user-password-1'), 'GET', '/api/attention')).body;
    expect([none.pickups, none.deliveries, none.upcoming, none.soldNoDate, none.deals, none.todosDue].flat()).toEqual([]);
    expect((await s.call(null, 'GET', '/api/attention')).status).toBe(401);
    expect((await s.call(u, 'GET', '/api/admin/metrics')).status).toBe(403);
  });
});

describe('manual leads and deleting', () => {
  it('adds a lead by hand from an email or call, assigned to the person adding it; repeat contact joins the existing lead', async () => {
    const { p, lead: webLead } = await projectWithLead();
    expect(webLead.channel).toBe('request');
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'm@test.com', name: 'Mo', password: 'user-password-1', role: 'user', projectIds: [p.id] });
    const mo = await s.login('m@test.com', 'user-password-1');

    expect((await s.call(mo, 'POST', '/api/leads', { projectId: p.id, channel: 'call', first_name: 'Bo' })).status).toBe(400); // no email or phone
    expect((await s.call(mo, 'POST', '/api/leads', { projectId: p.id, channel: 'fax', first_name: 'Bo', phone: '2145550199' })).status).toBe(400);
    const r = await s.call(mo, 'POST', '/api/leads', { projectId: p.id, channel: 'call', first_name: 'Bo', last_name: 'Diaz', phone: '(214) 555-0199', vehicle_interest: 'F-150', message: 'Called about the F-150' });
    expect(r.status).toBe(201);
    expect(r.body.lead).toMatchObject({ channel: 'call', first_name: 'Bo', phone: '2145550199', vehicle_interest: 'F-150', assigned_to: (await s.call(mo, 'GET', '/api/me')).body.user.id });
    await settle(s);
    const detail = (await s.call(mo, 'GET', `/api/leads/${r.body.lead.id}`)).body;
    expect(JSON.stringify(detail)).toContain('Called about the F-150');

    // the same email as the web lead adds to it instead of making a second lead
    const again = await s.call(mo, 'POST', '/api/leads', { projectId: p.id, channel: 'email', first_name: 'Ann', email: 'A@x.com', message: 'Emailed us' });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, lead: { id: webLead.id, channel: 'request' } });

    // not a member of this project
    const other = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Other' })).body.project;
    expect((await s.call(mo, 'POST', '/api/leads', { projectId: other.id, channel: 'call', first_name: 'X', phone: '2145550100' })).status).toBe(404);
  });

  it('admins can delete a lead for good; users cannot', async () => {
    const { p, lead } = await projectWithLead();
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/notes`, { text: 'note' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/emails`, { subject: 'Hi', text: 'Hello' });
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u2@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [p.id] });
    const u = await s.login('u2@test.com', 'user-password-1');
    expect((await s.call(u, 'DELETE', `/api/leads/${lead.id}`)).status).toBe(403);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/leads/${lead.id}`)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).status).toBe(404);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/leads/${lead.id}`)).status).toBe(404);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.total).toBe(0);
  });
});

describe('potential stage and mailbox servers', () => {
  it('counts deals, emails and calls by when they happened, for admins only', async () => {
    const { p, lead } = await projectWithLead();
    const other = await projectWithLead('Two', 'c@x.com');
    const add = async (email: string) => (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email } })).json().leadId as string;
    const [dealLost, lost, active, spam] = [await add('d@x.com'), await add('e@x.com'), await add('f@x.com'), await add('g@x.com')];
    await settle(s);
    const stage = (id: string, status: string) => s.call(s.adminAuth, 'PATCH', `/api/leads/${id}`, { status, ...(status === 'lost' ? { lost_reason: 'Price' } : {}) });
    // an old lead sold today counts today
    await s.sql`update leads set created_at = now() - interval '40 days' where id = ${lead.id}`;
    await stage(lead.id, 'deal'); await stage(lead.id, 'sold');
    await stage(dealLost, 'deal'); await stage(dealLost, 'lost');
    await stage(lost, 'lost'); await stage(active, 'deal');
    await stage(spam, 'sold'); await s.call(s.adminAuth, 'PATCH', `/api/leads/${spam}`, { is_spam: true });
    const deals = async (days: string) => (await s.call(s.adminAuth, 'GET', `/api/admin/metrics?days=${days}`)).body.deals;
    const d = await deals('7');
    expect(d.find((x: any) => x.project_id === p.id)).toMatchObject({ sold: 1, active_deals: 1, new_deals: 3, lost: 2, lost_deals: 1 });
    expect(d.find((x: any) => x.project_id === p.id).seconds_to_sell / 86400).toBeCloseTo(40, 1);
    expect(d.find((x: any) => x.project_id === null)).toMatchObject({ sold: 1, active_deals: 1, lost: 2 });
    // sold 10 days ago: not in the last 7 days; an active deal stays active however old it is
    await s.sql`update lead_events set created_at = now() - interval '10 days' where lead_id in ${s.sql([lead.id, active])}`;
    expect((await deals('7')).find((x: any) => x.project_id === p.id)).toMatchObject({ sold: 0, active_deals: 1, new_deals: 1 });
    expect((await deals('30')).find((x: any) => x.project_id === p.id)).toMatchObject({ sold: 1 });

    // emails: one to a lead who answered, one to a lead who did not, one from a stranger, one with a lead from another mail app
    await s.call(s.adminAuth, 'POST', `/api/leads/${active}/emails`, { subject: 'Hi', text: 'Hello' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${lost}/emails`, { subject: 'Hi', text: 'Hello' });
    await s.app.inject({ method: 'GET', url: new URL(s.transport.sent[0].html!.match(/src="([^"]+)"/)![1]).pathname });
    const reply = { uid: 1, messageId: '<r1@x.com>', inReplyTo: null, references: '', fromAddr: 'f@x.com', toAddrs: 'sales@dealer.test', subject: 'Re: Hi', text: 'Yes', html: null, date: new Date(Date.now() + 1000) };
    await s.services.email.ingest(p.id, reply);
    const copied = { fromName: '', seen: true, files: [] };
    s.transport.folders.inbox = [{ ...reply, ...copied }, { ...reply, ...copied, uid: 2, messageId: '<n1@x.com>', fromAddr: 'news@x.com' }];
    s.transport.folders.sent = [{ ...reply, ...copied, uid: 1, messageId: '<app@x.com>', fromAddr: 'sales@dealer.test', toAddrs: 'd@x.com' }];
    await s.services.mail.sync(p.id);
    const mails = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics/email?days=7')).body.metrics;
    const expected = { sent: 3, received: 1, other_sent: 0, other_received: 1, tracked: 2, opened: 1, leads_emailed: 3, leads_replied: 1 };
    expect(mails.find((x: any) => x.project_id === p.id)).toMatchObject(expected);
    expect(mails.find((x: any) => x.project_id === p.id).seconds_to_first).toBeLessThan(60);
    expect(mails.find((x: any) => x.project_id === null)).toMatchObject(expected);
    expect(mails.find((x: any) => x.project_id === other.p.id)).toBeUndefined();

    const [t] = await s.sql`insert into phone_threads (project_id, phone) values (${p.id}, '+12145550101') returning id`;
    await s.sql`insert into phone_calls (thread_id, direction, status, result, seconds) values
      (${t.id}, 'out', 'ended', 'person', 90), (${t.id}, 'out', 'ended', 'voicemail', 30), (${t.id}, 'in', 'ended', 'answered', 60), (${t.id}, 'in', 'ended', 'missed', 0)`;
    await s.sql`insert into phone_texts (thread_id, direction, status) values (${t.id}, 'out', 'sent'), (${t.id}, 'out', 'failed'), (${t.id}, 'in', 'received')`;
    expect((await s.call(s.adminAuth, 'GET', '/api/admin/metrics/phone?days=7')).body.metrics).toEqual([
      { project_id: p.id, calls_out: 2, reached: 1, calls_in: 2, missed: 1, talk_seconds: 150, texts_out: 1, texts_in: 1 }]);

    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [p.id] });
    const u = await s.login('u@test.com', 'user-password-1');
    for (const url of ['/api/admin/metrics', '/api/admin/metrics/email', '/api/admin/metrics/phone']) expect((await s.call(u, 'GET', url)).status).toBe(403);
  });

  it('gives the same numbers per user: the salesperson, else who did it', async () => {
    const { p, lead } = await projectWithLead();
    const add = async (email: string) => (await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email } })).json().leadId as string;
    const [second, third] = [await add('d@x.com'), await add('e@x.com')];
    await settle(s);
    const { user: mo } = (await s.call(s.adminAuth, 'POST', '/api/users', { email: 'm@test.com', name: 'Mo', password: 'user-password-1', role: 'user', projectIds: [p.id] })).body;
    const moAuth = await s.login('m@test.com', 'user-password-1');
    // the admin marks Mo's lead sold: Mo's sale. Mo loses a lead without a salesperson: Mo's too.
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'sold', assigned_to: mo.id });
    await s.call(moAuth, 'PATCH', `/api/leads/${second}`, { status: 'lost', lost_reason: 'Price' });
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${third}`, { status: 'deal' });
    const deals = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=7')).body.dealsByUser;
    const row = (rows: any[], id: string | null) => rows.find((x) => x.user_id === id);
    expect(row(deals, mo.id)).toMatchObject({ sold: 1, lost: 1, active_deals: 0 });
    expect(row(deals, s.admin.id)).toMatchObject({ sold: 0, lost: 0, active_deals: 1 });

    // both write to the same lead; the answer is to Mo, who wrote last. A lead who writes first belongs to nobody yet.
    await s.call(s.adminAuth, 'POST', `/api/leads/${third}/emails`, { subject: 'Hi', text: 'Hello' });
    await s.call(moAuth, 'POST', `/api/leads/${third}/emails`, { subject: 'Hi', text: 'Hello again' });
    const mail = (uid: number, fromAddr: string) => ({ uid, messageId: `<r${uid}@x.com>`, inReplyTo: null, references: '', fromAddr, toAddrs: 'sales@dealer.test', subject: 'Re', text: 'Yes', html: null, date: new Date(Date.now() + 1000) });
    await s.services.email.ingest(p.id, mail(1, 'e@x.com'));
    await s.services.email.ingest(p.id, mail(2, 'd@x.com'));
    const mails = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics/email?days=7')).body;
    expect(row(mails.users, mo.id)).toMatchObject({ sent: 1, received: 1, leads_emailed: 1, leads_replied: 1, seconds_to_first: null });
    expect(row(mails.users, s.admin.id)).toMatchObject({ sent: 1, received: 0, leads_emailed: 1, leads_replied: 1 });
    expect(row(mails.users, s.admin.id).seconds_to_first).toBeLessThan(60);
    expect(row(mails.users, null)).toMatchObject({ sent: 0, received: 1 });
    // one lead for everyone together, though two people wrote to them
    expect(mails.metrics.find((x: any) => x.project_id === null)).toMatchObject({ sent: 2, received: 2, leads_emailed: 1, leads_replied: 1 });

    const [t] = await s.sql`insert into phone_threads (project_id, phone) values (${p.id}, '+12145550101') returning id`;
    await s.sql`insert into phone_calls (thread_id, direction, status, result, seconds, user_id) values (${t.id}, 'out', 'ended', 'person', 90, ${mo.id}), (${t.id}, 'in', 'ended', 'missed', 0, null)`;
    await s.sql`insert into phone_texts (thread_id, direction, status, user_id, created_at) values (${t.id}, 'out', 'sent', ${mo.id}, now() - interval '1 minute'), (${t.id}, 'in', 'received', null, now())`;
    const calls = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics/phone?days=7')).body.users;
    expect(row(calls, mo.id)).toMatchObject({ calls_out: 1, reached: 1, calls_in: 0, talk_seconds: 90, texts_out: 1, texts_in: 1 });
    expect(row(calls, null)).toMatchObject({ calls_in: 1, missed: 1, texts_in: 0 });
  });

  it('has a Potential stage that lists across projects and counts in metrics', async () => {
    const { p, lead } = await projectWithLead();
    expect((await s.call(s.adminAuth, 'PATCH', `/api/leads/${lead.id}`, { status: 'potential' })).body.lead.status).toBe('potential');
    const r = (await s.call(s.adminAuth, 'GET', '/api/leads?status=potential')).body;
    expect(r.leads.map((l: any) => l.id)).toEqual([lead.id]);
    const m = (await s.call(s.adminAuth, 'GET', '/api/admin/metrics?days=30')).body.metrics.find((x: any) => x.project_id === p.id);
    expect(m).toMatchObject({ received: 1, potential: 1 });
  });

  it('cleans pasted server links like https://smtp.titan.email/ and rejects nonsense', async () => {
    const p = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Hosts' })).body.project;
    const ok = await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, { ...mailbox, smtp_host: ' https://smtp.titan.email/ ', imap_host: 'imaps://imap.titan.email:993' });
    expect(ok.status).toBe(200);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/mailbox`)).body.mailbox).toMatchObject({ smtp_host: 'smtp.titan.email', imap_host: 'imap.titan.email' });
    const bad = await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, { ...mailbox, smtp_host: 'smtp titan email' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('smtp.example.com');
  });
});

describe('to-dos on leads', () => {
  it('adds, ticks off and deletes to-dos; due ones show in Needs attention; counts in the list', async () => {
    const { p, lead } = await projectWithLead();
    const { today } = (await s.call(s.adminAuth, 'GET', '/api/attention')).body;
    const a = await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/todos`, { text: '  Send trade-in photos ', due_date: today });
    expect(a.status).toBe(201);
    expect(a.body.todo).toMatchObject({ text: 'Send trade-in photos', due_date: today, done_at: null });
    const b = (await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/todos`, { text: 'Call back after 5pm' })).body.todo;
    expect((await s.call(s.adminAuth, 'POST', `/api/leads/${lead.id}/todos`, { text: '  ' })).status).toBe(400);

    const list = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads[0];
    expect(list).toMatchObject({ open_todos: 2, next_due: today });
    const att = (await s.call(s.adminAuth, 'GET', '/api/attention')).body;
    expect(att.todosDue.map((t: any) => t.todo_text)).toEqual(['Send trade-in photos']);

    const done = (await s.call(s.adminAuth, 'PATCH', `/api/todos/${a.body.todo.id}`, { done: true })).body.todo;
    expect(done.done_at).not.toBeNull();
    const detail = (await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body;
    expect(detail.todos.map((t: any) => t.text)).toEqual(['Call back after 5pm', 'Send trade-in photos']); // open first
    expect(detail.timeline.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['todo_added', 'todo_done']));
    expect((await s.call(s.adminAuth, 'GET', '/api/attention')).body.todosDue).toHaveLength(0);

    // someone outside the project can't see or change them
    const other = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Other' })).body.project;
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'o@test.com', name: 'o', password: 'user-password-1', role: 'user', projectIds: [other.id] });
    const o = await s.login('o@test.com', 'user-password-1');
    expect((await s.call(o, 'PATCH', `/api/todos/${b.id}`, { done: true })).status).toBe(404);
    expect((await s.call(o, 'POST', `/api/leads/${lead.id}/todos`, { text: 'x' })).status).toBe(404);

    expect((await s.call(s.adminAuth, 'DELETE', `/api/todos/${b.id}`)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${lead.id}`)).body.todos).toHaveLength(1);
  });
});
