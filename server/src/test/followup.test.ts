import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayAsked, followUp, leaveOut, notBuying, soundsUrgent, type FollowUpFacts } from '../modules/leads/followup.js';
import { setup, settle } from './helpers.js';

const at = (s: string) => new Date(s);
const now = at('2026-12-30T17:00:00Z'); // Wednesday noon Eastern
const lead = (x: Partial<FollowUpFacts> = {}): FollowUpFacts => ({
  status: 'working', created_at: at('2026-12-27T15:00:00Z'), returned_at: null, followup_off_on: null, next_due: null,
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
