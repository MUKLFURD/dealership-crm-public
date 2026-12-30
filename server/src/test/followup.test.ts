import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayAsked, emailFollowUpDue, followUp, leaveOut, notBuying, soundsUrgent, type FollowUpFacts } from '../modules/leads/followup.js';
import { setup, settle } from './helpers.js';

const at = (s: string) => new Date(s);
const now = at('2026-12-30T17:00:00Z'); // Wednesday noon Eastern
const lead = (x: Partial<FollowUpFacts> = {}): FollowUpFacts => ({
  email: 'a@x.com', phone: '3055550101', status: 'working', created_at: at('2026-12-27T15:00:00Z'), returned_at: null, followup_off_on: null, next_due: null,
  asked_at: null, notes: [], out: [at('2026-12-27T15:05:00Z')], in_at: null, spoke_at: null, ...x });
const note = (text: string, when = '2026-12-29T15:00:00Z', day = false) => ({ text, at: at(when), day });
const why = (x: Partial<FollowUpFacts>) => followUp(lead(x), now)?.reason ?? null;

describe('follow-up rules', () => {
  it('leaves out 407, wanna come and full loan', () => {
    for (const t of ['407', 'From 407, no answer', '407 number', '(407) 555-0101', '407.555.0101', 'Wanna come', 'he wants to come Saturday', 'want to come see it', 'FULL LOAN', 'needs full-loan'])
      expect(leaveOut(t), t).toBe(true);
    for (const t of ['', 'pays $407/mo', 'at 1,407 miles', '555-407-1234', '4070', "doesn't want to come", 'no full loan', 'not a full loan', 'loan approved', 'will come back to me'])
      expect(leaveOut(t), t).toBe(false);
  });

  it('leaves out who is not buying, until they ask again', () => {
    for (const t of ['Not interested', 'no longer interested', "isn’t interested anymore", 'called, not really interested', 'lost interest', 'bought elsewhere', 'Bought a car somewhere else',
      'got one from another dealer', 'purchased at a different dealership', 'already bought', 'WRONG NUMBER', 'wrong person', "Why it's lost: Bought from another dealer"])
      expect(notBuying(t), t).toBe(true);
    for (const t of ['very interested', 'not interested in financing', 'not interested in a trade-in', "hasn't bought elsewhere", 'already bought two cars from us', 'new number', 'got another call', 'looking elsewhere too'])
      expect(notBuying(t), t).toBe(false);
    expect(why({ notes: [note('Not interested')] })).toBeNull();
    expect(why({ status: 'potential', notes: [note('wrong number', '2026-12-28T15:00:00Z', true)] })).toBeNull();
    expect(why({ created_at: at('2026-11-01T15:00:00Z'), asked_at: at('2026-12-28T15:00:00Z'), notes: [note('bought elsewhere', '2026-11-03T15:00:00Z')] })).toBe('Follow-up 1 of 3');
  });

  it('reads the day a comment asks for', () => {
    const tue = at('2026-12-29T15:00:00Z');
    const cases: [string, string | null][] = [['call back tomorrow', '2026-12-30'], ['Call Friday', '2027-01-01'], ['called, wants Thursday', '2026-12-31'],
      ['in 3 days', '2027-01-01'], ['in two weeks', '2027-01-12'], ['call 1/5', '2027-01-05'], ['next week', '2027-01-04'], ['call tuesday', '2027-01-05'], ['call him today', '2026-12-29'],
      ['Called Monday', null], ['called back monday', null], ['last Friday no answer', null], ['no answer today', null], ['Left VM', null], ['wants 3/4 ton', '2027-03-04'], ['24/7', null]];
    for (const [t, want] of cases) expect(dayAsked(t, tue), t).toBe(want);
    expect(soundsUrgent('Ready to buy')).toBe(true);
    expect(soundsUrgent('not ready')).toBe(false);
  });

  it('decides who is due today', () => {
    expect(why({})).toBe('Follow-up 1 of 3');
    expect(why({ notes: [note('Left VM', '2026-12-28T15:00:00Z', true), note('Texted', '2026-12-29T15:00:00Z', true)] })).toBe('Follow-up 3 of 3');
    expect(why({ notes: ['27', '28', '29'].map((d) => note('No answer', `2026-12-${d}T16:00:00Z`, true)) })).toBeNull();
    // writing or calling on three days after the first contact counts too, even without notes
    expect(why({ created_at: at('2026-12-25T15:00:00Z'), out: ['25', '26', '27', '28'].map((d) => at(`2026-12-${d}T16:00:00Z`)) })).toBeNull();
    // a new request starts the count again
    expect(why({ created_at: at('2026-11-01T15:00:00Z'), asked_at: at('2026-12-28T15:00:00Z'), notes: ['02', '03', '04'].map((d) => note('No answer', `2026-11-${d}T16:00:00Z`, true)) })).toBe('Follow-up 1 of 3');
    expect(why({ status: 'lost' })).toBeNull();
    expect(why({ status: 'sold' })).toBeNull();
    expect(why({ status: 'deal' })).toBeNull();
    expect(why({ status: 'deal', next_due: '2026-12-30' })).toBe('To-do due today');
    expect(why({ created_at: at('2026-12-30T14:00:00Z'), out: [] })).toBeNull(); // came in today
    expect(why({ notes: [note('No answer', '2026-12-30T15:00:00Z')] })).toBeNull(); // worked on today
    expect(why({ notes: [note('Call Friday')] })).toBeNull();
    expect(why({ notes: [note('call tomorrow')] })).toBe('Comment says today');
    expect(why({ notes: [note('call tomorrow')], out: [at('2026-12-30T15:00:00Z')] })).toBeNull(); // done
    expect(why({ created_at: at('2026-12-01T15:00:00Z'), out: [] })).toBeNull(); // too old
    expect(why({ status: 'potential', created_at: at('2026-12-01T15:00:00Z'), out: [] })).toBe('Follow-up 1 of 3');
    expect(why({ in_at: at('2026-12-29T15:00:00Z') })).toBe('Waiting for your answer');
    expect(why({ in_at: at('2026-12-29T15:00:00Z'), spoke_at: at('2026-12-29T16:00:00Z') })).toBe('Follow-up 1 of 3');
    expect(why({ followup_off_on: '2026-12-30' })).toBeNull();
    expect(why({ followup_off_on: '2026-12-29' })).toBe('Follow-up 1 of 3');
  });
});

describe('follow-up emails to leads without a phone', () => {
  const due = (x: Partial<FollowUpFacts> = {}) => emailFollowUpDue(lead({ phone: null, created_at: at('2026-12-28T15:00:00Z'), out: [at('2026-12-28T22:00:00Z')], ...x }), now);

  it('is due 2 days after our last email, while they have not answered', () => {
    expect(due()).toBe(true);
    expect(due({ out: [at('2026-12-29T14:00:00Z')] })).toBe(false);
    expect(due({ phone: '3055550101' })).toBe(false);
    expect(due({ email: null })).toBe(false);
    expect(due({ out: [] })).toBe(false); // never emailed: that is a first email
    expect(due({ in_at: at('2026-12-29T15:00:00Z') })).toBe(false);
    expect(due({ asked_at: at('2026-12-29T15:00:00Z') })).toBe(false);
    for (const status of ['deal', 'sold', 'lost']) expect(due({ status }), status).toBe(false);
    expect(due({ followup_off_on: '2026-12-30' })).toBe(false);
  });

  it('stops after 3, for the same comments as the Follow-up list, and for old leads', () => {
    const sent = (...days: string[]) => ({ created_at: at('2026-12-20T15:00:00Z'), out: days.map((d) => at(`2026-12-${d}T16:00:00Z`)) });
    expect(due(sent('22', '24', '26'))).toBe(true);
    expect(due(sent('22', '24', '26', '28'))).toBe(false);
    expect(due({ ...sent('22', '24', '26', '28'), in_at: at('2026-12-25T15:00:00Z') })).toBe(true); // they wrote in between: counted from there
    expect(due({ notes: ['27', '28', '29'].map((d) => note('Emailed', `2026-12-${d}T16:00:00Z`, true)), created_at: at('2026-12-26T15:00:00Z') })).toBe(false);
    for (const t of ['407', 'wants to come', 'full loan', 'not interested', 'bought elsewhere', 'email him Friday']) expect(due({ notes: [note(t)] }), t).toBe(false);
    expect(due({ notes: [note('asked about colors')] })).toBe(true);
    const old = { created_at: at('2026-12-01T15:00:00Z'), out: [at('2026-12-01T16:00:00Z')] };
    expect(due(old)).toBe(false);
    expect(due({ ...old, status: 'potential' })).toBe(true);
  });

  it('keeps a lead off the Follow-up list too until the next email is due', () => {
    expect(why({ phone: null, out: [at('2026-12-29T14:00:00Z')] })).toBeNull();
    expect(why({ phone: null, out: [at('2026-12-28T14:00:00Z')] })).toBe('Follow-up 1 of 3');
    expect(why({ out: [at('2026-12-29T14:00:00Z')] })).toBe('Follow-up 1 of 3');
  });
});

describe('writing the follow-up emails', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { s = await setup(); });
  afterEach(async () => { await s.close(); });

  const mailbox = { from_name: 'Sales', email: 'sales@one.test', smtp_host: 'smtp.x', smtp_port: 465, smtp_secure: true, smtp_user: 'u', smtp_pass: 'p',
    imap_host: 'imap.x', imap_port: 993, imap_secure: true, imap_user: 'u', imap_pass: 'p', enabled: true };
  const call = (method: string, url: string, body?: object) => s.call(s.adminAuth, method as any, url, body);
  const queue = async (p: any) => (await call('GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue;
  const later = async (days: number) => {
    const ago = `${days} days`;
    for (const t of ['leads', 'lead_events', 'emails', 'ai_drafts']) await s.sql`update ${s.sql(t)} set created_at = created_at - ${ago}::interval`;
    await s.sql`update ai_drafts set updated_at = updated_at - ${ago}::interval`;
  };
  const write = async () => { const n = await s.services.ai.draftFollowUps(); await settle(s); await s.services.ai.idle(); return n; };
  /** A project with a lead without a phone and one with, both sent their first email. */
  const start = async () => {
    const p = (await call('POST', '/api/projects', { name: 'One', dealership: 'One', address: '1 Main St' })).body.project;
    expect((await call('PUT', `/api/projects/${p.id}/mailbox`, mailbox)).status).toBe(200);
    await call('PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
    await s.services.email.poll(p.id);
    for (const payload of [{ email: 'mail@x.com', first_name: 'Mail' }, { email: 'phone@x.com', first_name: 'Phone', phone: '305-555-0101' }])
      await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload });
    await settle(s); await s.services.ai.idle();
    for (const x of await queue(p)) expect((await call('POST', `/api/drafts/${x.draft.id}/send`)).status).toBe(200);
    return { p, id: (await s.sql`select id from leads where email = 'mail@x.com'`)[0].id as string };
  };

  it('writes one every 2 days for a person to send, in the same conversation, 3 at most', async () => {
    const { p } = await start();
    expect(await write()).toBe(0);
    for (let n = 1; n <= 3; n++) {
      await later(2);
      expect(await write(), `follow-up ${n}`).toBe(1);
      expect(await write()).toBe(0); // already waiting
      const sent = s.transport.sent.length;
      const q = await queue(p);
      expect(q).toMatchObject([{ section: 'followup', lead: { first_name: 'Mail' }, draft: { kind: 'followup', subject: 'Re: About your inquiry' } }]);
      const prompt = s.provider.calls.at(-1)!.user;
      expect(prompt).toContain('Write a follow-up email');
      expect(prompt).toContain('First email body'); // sees what we wrote before
      expect(prompt.includes('This is the last follow-up')).toBe(n === 3);
      expect(s.transport.sent).toHaveLength(sent); // nothing goes out by itself
      expect((await call('POST', `/api/drafts/${q[0].draft.id}/send`)).status).toBe(200);
      expect(s.transport.sent.at(-1)).toMatchObject({ to: 'mail@x.com', subject: 'Re: About your inquiry', inReplyTo: expect.stringMatching(/^<out-/) });
      expect(await queue(p)).toEqual([]);
      expect(await write()).toBe(0);
    }
    await later(2);
    expect(await write()).toBe(0);
  });

  it('a discarded one is not written again, and a changed one is still a follow-up', async () => {
    const { p, id } = await start();
    await later(2); await write();
    const changed = (await call('POST', `/api/leads/${id}/drafts`, { instructions: 'shorter', current: { subject: 'x', body: 'My words' } })).body.draft;
    expect(changed).toMatchObject({ kind: 'followup', subject: 'Re: About your inquiry' });
    expect((await queue(p)).map((x: any) => x.draft.id)).toEqual([changed.id]);
    await call('DELETE', `/api/drafts/${changed.id}`);
    expect(await queue(p)).toEqual([]);
    await later(3);
    expect(await write()).toBe(0);
  });

  it('leaves the queue when they answer, get a phone number, or a comment rules it out', async () => {
    const { p, id } = await start();
    await later(2); await write();
    await call('PATCH', `/api/leads/${id}`, { phone: '305-555-0199' });
    expect(await queue(p)).toEqual([]);
    await call('PATCH', `/api/leads/${id}`, { phone: null });
    expect(await queue(p)).toHaveLength(1);
    s.transport.inbox.push({ uid: 1, messageId: '<in@x.com>', inReplyTo: null, references: '', fromAddr: 'mail@x.com', toAddrs: 'sales@one.test',
      subject: 'Re: About your inquiry', text: 'Is it still there?', html: null, date: new Date() });
    await s.services.email.poll(p.id); await settle(s); await s.services.ai.idle();
    expect(await queue(p)).toMatchObject([{ section: 'reply', draft: { kind: 'reply' } }]);
    expect((await call('GET', `/api/leads/${id}/drafts`)).body.drafts.map((d: any) => d.kind)).not.toContain('followup');
    // our answer starts the 2 days again; then a comment stops it
    await call('POST', `/api/drafts/${(await queue(p))[0].draft.id}/send`);
    await later(2); expect(await write()).toBe(1);
    await call('PATCH', `/api/leads/${id}`, { comment: 'Not interested' });
    expect(await queue(p)).toEqual([]);
  });

  it('waits for a scheduled email, an AI that is down, and can be switched off per project', async () => {
    const { p, id } = await start();
    await later(2);
    await call('PUT', `/api/projects/${p.id}/ai-guide`, { auto_followup_draft: false });
    expect(await write()).toBe(0);
    await call('PUT', `/api/projects/${p.id}/ai-guide`, { auto_followup_draft: true });
    const sch = await call('POST', `/api/leads/${id}/scheduled`, { subject: 'Hi', html: 'Later', sendAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(sch.status).toBe(200);
    expect(await write()).toBe(0);
    await call('DELETE', `/api/scheduled/${sch.body.scheduled.id}`);
    const usual = s.provider.draft;
    s.services.ai.retryDelayMs = 0;
    s.provider.draft = async () => { throw new Error('AI is down'); };
    expect(await write()).toBe(1);
    s.provider.draft = usual;
    expect(await write()).toBe(0); // not again right away
    await s.sql`update ai_drafts set updated_at = updated_at - interval '2 hours' where status = 'failed'`;
    expect(await write()).toBe(1);
    expect(await queue(p)).toMatchObject([{ section: 'followup' }]);
  });
});

describe('follow-up list', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { s = await setup(); });
  afterEach(async () => { await s.close(); });

  it('lists who is due, potential on top then by urgency, and × takes one off for today', async () => {
    const p = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'One', dealership: 'One', address: '1 Main St' })).body.project;
    const ids: Record<string, string> = {};
    for (const n of ['plain', 'wrote', 'potential', 'blocked', 'done', 'todo', 'today']) {
      await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { email: `${n}@x.com`, first_name: n } });
      await settle(s);
      ids[n] = (await s.sql`select id from leads where email = ${`${n}@x.com`}`)[0].id;
    }
    const patch = (n: string, body: object) => s.call(s.adminAuth, 'PATCH', `/api/leads/${ids[n]}`, body);
    await patch('potential', { status: 'potential' });
    await patch('blocked', { comment: 'Wants to come' });
    await patch('done', { day1_note: 'VM', day2_note: 'VM', day3_note: 'VM' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${ids.todo}/todos`, { text: 'Send price', due_date: '2020-01-01' });
    // everything but "today" happened three days ago
    await s.sql`update leads set created_at = created_at - interval '3 days', day1_note_at = day1_note_at - interval '3 days', day2_note_at = day2_note_at - interval '3 days', day3_note_at = day3_note_at - interval '3 days' where id <> ${ids.today}`;
    await s.sql`update lead_events set created_at = created_at - interval '3 days' where lead_id <> ${ids.today}`;
    await s.sql`insert into lead_events (lead_id, kind, created_at) values (${ids.wrote}, 'email_in', now() - interval '1 day')`;

    const list = async (auth = s.adminAuth) => (await s.call(auth, 'GET', `/api/leads?projectId=${p.id}&followup=true`)).body;
    const names = async () => (await list()).leads.map((l: any) => l.first_name);
    expect(await names()).toEqual(['potential', 'wrote', 'todo', 'plain']);
    expect((await list()).leads[1].followup).toEqual({ level: 0, reason: 'Waiting for your answer', done: 0 });

    const before = (await s.call(s.adminAuth, 'GET', `/api/leads/${ids.wrote}`)).body;
    expect((await s.call(s.adminAuth, 'PUT', `/api/leads/${ids.wrote}/followup`, { off: true })).status).toBe(200);
    expect(await names()).toEqual(['potential', 'todo', 'plain']);
    const after = (await s.call(s.adminAuth, 'GET', `/api/leads/${ids.wrote}`)).body;
    expect(after.lead).toMatchObject({ status: before.lead.status, last_activity_at: before.lead.last_activity_at });
    expect(after.timeline).toEqual(before.timeline);
    await s.call(s.adminAuth, 'PUT', `/api/leads/${ids.wrote}/followup`, { off: false });
    expect(await names()).toContain('wrote');

    // someone outside the project sees nothing and can't take a lead off
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'U', password: 'user-password-1', role: 'user', projectIds: [] });
    const outsider = await s.login('u@test.com', 'user-password-1');
    expect((await list(outsider)).leads).toEqual([]);
    expect((await s.call(outsider, 'PUT', `/api/leads/${ids.plain}/followup`, { off: true })).status).toBe(404);
  });
});
