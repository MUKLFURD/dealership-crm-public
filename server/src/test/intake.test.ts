import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';
import { extractContact } from '../modules/intake/service.js';
import { parseIntakeBody } from '../modules/intake/parse.js';
import { parseMail } from '../modules/email/transport.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

async function project(name = 'Main St Motors') {
  const r = await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address: '1 Main St' });
  return r.body.project as { id: string; intake_token: string };
}
const mailbox = {
  from_name: 'Main St Motors', email: 'sales@mainst.test', smtp_host: 'smtp.test', smtp_port: 587, smtp_secure: false,
  smtp_user: 'sales', smtp_pass: 'pw', imap_host: 'imap.test', imap_port: 993, imap_secure: true, imap_user: 'sales', imap_pass: 'pw',
};
const ADF = `<?xml version="1.0"?><?adf version="1.0"?>
<adf><prospect><requestdate>2026-12-20T10:00:00</requestdate>
<vehicle interest="buy" status="used"><year>2021</year><make>Toyota</make><model>RAV4</model><trim>XLE</trim></vehicle>
<customer><contact><name part="first">Dana</name><name part="last">O&apos;Neil</name>
<email>dana@x.com</email><phone type="voice">(305) 555-0199</phone><address><postalcode>33101</postalcode></address></contact>
<comments><![CDATA[Is it still for sale & can I test drive?]]></comments></customer>
<vendor><vendorname>Main St Motors</vendorname></vendor><provider><name part="full">AutoTrader</name></provider>
</prospect></adf>`;

describe('reading inquiries in any format', () => {
  it('reads ADF, nested JSON, field lists, Contact Form 7 / Elementor names and plain text', () => {
    expect(extractContact(parseIntakeBody(ADF, 'text/xml'))).toMatchObject({
      firstName: 'Dana', lastName: "O'Neil", email: 'dana@x.com', phone: '(305) 555-0199', postalCode: '33101',
      vehicleInterest: '2021 Toyota RAV4 XLE', message: 'Is it still for sale & can I test drive?', source: 'AutoTrader',
    });
    expect(extractContact({ lead: { customer: { first_name: 'Ann', email: 'ann@x.com', phone: '3055550100' } } }))
      .toMatchObject({ firstName: 'Ann', email: 'ann@x.com', phone: '3055550100' });
    expect(extractContact({ fields: [{ label: 'Full Name', value: 'Bo Diaz' }, { label: 'E-mail', value: 'bo@x.com' }] }))
      .toMatchObject({ firstName: 'Bo', lastName: 'Diaz', email: 'bo@x.com' });
    expect(extractContact({ 'your-name': 'Cy Ray', 'your-email': 'cy@x.com', 'your-message': 'Hi' }))
      .toMatchObject({ firstName: 'Cy', lastName: 'Ray', email: 'cy@x.com', message: 'Hi' });
    expect(extractContact(parseIntakeBody('fields%5Bemail%5D%5Bvalue%5D=el%40x.com&fields%5Bname%5D%5Bvalue%5D=El', 'application/x-www-form-urlencoded')))
      .toMatchObject({ firstName: 'El', email: 'el@x.com' });
    expect(extractContact({ 'Phone Number (required)': '305-555-0101', 'Your Name': 'Flo' })).toMatchObject({ firstName: 'Flo', phone: '305-555-0101' });
    expect(extractContact(parseIntakeBody('Name: Gus Lee\nEmail: gus@x.com\nPhone: 305 555 0102', 'text/plain')))
      .toMatchObject({ firstName: 'Gus', lastName: 'Lee', email: 'gus@x.com' });
    // an email anywhere in the payload is still found
    expect(extractContact({ contact_info: 'reach me at hal@x.com' }).email).toBe('hal@x.com');
  });

  it('a broken email without a parser error still keeps who sent it', async () => {
    const m = await parseMail(5, Buffer.from('From: Ivy <ivy@x.com>\r\nSubject: Car\r\nMessage-ID: <m5@x>\r\n\r\nhello'));
    expect(m.fromAddr).toContain('ivy@x.com');
  });
});

describe('no inquiry is lost', () => {
  const post = (token: string, payload: string, contentType?: string) => s.app.inject({
    method: 'POST', url: `/api/intake/${token}`, payload, headers: contentType ? { 'content-type': contentType } : {},
  });

  it('accepts ADF/XML, plain text, broken JSON and odd content types instead of refusing them', async () => {
    const p = await project();
    const adf = await post(p.intake_token, ADF, 'application/xml');
    expect(adf.statusCode).toBe(200);
    expect(adf.json().created).toBe(true);
    expect((await post(p.intake_token, 'Name: Gus\nPhone: 305 555 0102', 'text/plain')).json().created).toBe(true);
    // cut-off JSON: the email in it is still found
    expect((await post(p.intake_token, '{"email": "jo@x.com", "name": "Jo"', 'application/json')).json().created).toBe(true);
    // no way to reach them: saved with its raw text for review
    expect((await post(p.intake_token, '<form><name>Ken</name></form>', 'application/xml')).statusCode).toBe(202);
    expect((await post(p.intake_token, JSON.stringify({ email: 'k@x.com' }), 'text/plain;charset=UTF-8')).json().created).toBe(true);
    expect((await post(p.intake_token, JSON.stringify({ email: 'nul@x.com', message: 'a\u0000b' }), 'application/json')).json().created).toBe(true);
    const leads = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}&limit=100`)).body.leads;
    expect(leads.map((l: any) => l.email ?? l.phone).sort()).toEqual(['3055550102', 'dana@x.com', 'jo@x.com', 'k@x.com', 'nul@x.com']);
    const review = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries;
    expect(review).toHaveLength(1);
    expect(review[0]).toMatchObject({ status: 'no_contact', contact: { firstName: 'Ken' } });
    expect(review[0].raw_body).toContain('<name>Ken</name>');
    // the log has every inquiry
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries?view=all`)).body.inquiries).toHaveLength(6);
    // the log follows the shared date filter: one inquiry from 2 days ago is in "Last 72 hours" but not "Today" or "Last 24 hours"
    await s.sql`update inquiries set received_at = now() - interval '2 days' where id = ${review[0].id}`;
    const log = async (days: string) => (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries?view=all&days=${days}`)).body.inquiries.length;
    expect(await log('today')).toBe(5);
    expect(await log('1')).toBe(5);
    expect(await log('3')).toBe(6);
    expect(await log('all')).toBe(6);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries?view=all&days=5`)).status).toBe(400);
  });

  it('makes a lead with only a name or a short phone, keeping the phone as sent', async () => {
    const p = await project();
    const r = (await post(p.intake_token, JSON.stringify({ name: 'Lu Park', phone: '555-0123' }), 'application/json')).json();
    expect(r.created).toBe(true);
    const lead = (await s.call(s.adminAuth, 'GET', `/api/leads/${r.leadId}`)).body;
    expect(lead.lead.first_name).toBe('Lu');
    expect(lead.timeline.find((e: any) => e.kind === 'inquiry').body.note).toMatch(/Phone as sent: 555-0123/);
  });

  it('two people who share an email or phone are one lead, with the other name on its timeline', async () => {
    const p = await project();
    const send = (o: object) => post(p.intake_token, JSON.stringify(o), 'application/json').then((r) => r.json());
    const a = await send({ first_name: 'Mike', email: 'family@x.com' });
    for (const o of [{ first_name: 'Sara' }, { first_name: 'mike' }, {}]) {
      expect(await send({ ...o, email: 'family@x.com' })).toMatchObject({ created: false, leadId: a.leadId });
    }
    const { lead, timeline } = (await s.call(s.adminAuth, 'GET', `/api/leads/${a.leadId}`)).body;
    expect(lead.first_name).toBe('Mike');
    expect(timeline.filter((e: any) => e.kind === 'inquiry').map((e: any) => e.body.note))
      .toEqual(['New lead.', 'Repeat inquiry. Name given this time: Sara.', 'Repeat inquiry.', 'Repeat inquiry.']);
  });

  it('saves the inquiry when making the lead fails, retries it, and lets someone make or dismiss the rest', async () => {
    const p = await project();
    const real = s.services.leads.upsertFromInquiry.bind(s.services.leads);
    s.services.leads.upsertFromInquiry = async () => { throw new Error('database hiccup'); };
    const r = await post(p.intake_token, JSON.stringify({ name: 'Ned', email: 'ned@x.com' }), 'application/json');
    expect(r.statusCode).toBe(202);
    s.services.leads.upsertFromInquiry = real;
    let review = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries;
    expect(review[0]).toMatchObject({ status: 'failed', error: 'database hiccup' });
    await s.sql`update inquiries set received_at = now() - interval '5 minutes'`;
    expect(await s.services.intake.retryFailed()).toBe(1);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries).toHaveLength(0);

    // nothing to reach a person by: kept for review; someone fixes it by hand, or dismisses it
    await post(p.intake_token, JSON.stringify({ comment_box: 'call me back' }), 'application/json');
    await post(p.intake_token, JSON.stringify({ foo: 'bar' }), 'application/json');
    review = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries;
    expect(review).toHaveLength(2);
    const callMe = review.find((i: any) => i.contact.message === 'call me back');
    const made = await s.call(s.adminAuth, 'POST', `/api/inquiries/${callMe.id}/lead`, { first_name: 'Olga', phone: '3055550111', message: 'call me back' });
    expect(made.body.created).toBe(true);
    const other = review.find((i: any) => i.id !== callMe.id);
    await s.call(s.adminAuth, 'POST', `/api/inquiries/${other.id}/dismiss`);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/inquiries`)).body.inquiries).toHaveLength(0);
  });

  it('turns lead-provider emails (ADF) into leads, and lists other unknown senders for review', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.services.email.poll(p.id); // first check marks "now"
    const mail = (uid: number, fromAddr: string, subject: string, text: string) => ({
      uid, messageId: `<m${uid}@x>`, inReplyTo: null, references: '', fromAddr, toAddrs: 'sales@mainst.test', subject, text, html: null, date: new Date(),
    });
    s.transport.inbox.push(mail(1, 'leads@autotrader.test', 'New lead', ADF));
    s.transport.inbox.push(mail(2, 'pat@x.com', 'Do you have a Civic?', 'Looking for a 2020 Civic. Pat'));
    await s.services.email.poll(p.id);
    const leads = (await s.call(s.adminAuth, 'GET', `/api/leads?projectId=${p.id}`)).body.leads;
    expect(leads.map((l: any) => l.email)).toEqual(['dana@x.com']);
    const un = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/unmatched-emails`)).body.emails;
    expect(un.map((e: any) => e.from_addr)).toEqual(['pat@x.com']);
    const made = await s.call(s.adminAuth, 'POST', `/api/emails/${un[0].id}/lead`, { first_name: 'Pat', vehicle_interest: '2020 Civic' });
    expect(made.body.created).toBe(true);
    const emails = (await s.call(s.adminAuth, 'GET', `/api/leads/${made.body.leadId}/emails`)).body.emails;
    expect(emails).toHaveLength(1);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/unmatched-emails`)).body.emails).toHaveLength(0);
  });

  it('one email that cannot be saved does not stop or skip the rest', async () => {
    const p = await project();
    await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, mailbox);
    await s.services.email.poll(p.id);
    const mail = (uid: number, text: string) => ({
      uid, messageId: `<n${uid}@x>`, inReplyTo: null, references: '', fromAddr: `c${uid}@x.com`, toAddrs: 'sales@mainst.test',
      subject: `Hi ${uid}`, text, html: null, date: new Date(),
    });
    s.transport.inbox.push(mail(1, 'one'), mail(2, 'bad\u0000text'), mail(3, 'three'));
    expect(await s.services.email.poll(p.id)).toBe(3);
    const un = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/unmatched-emails`)).body.emails;
    expect(un).toHaveLength(3);
  });

  it('keeps each project separate: the same person on two projects is two leads, with their own emails', async () => {
    const a = await project('Main St Motors');
    const b = await project('North Lot');
    const send = (token: string) => post(token, JSON.stringify({ first_name: 'Rae', email: 'rae@x.com', phone: '3055550177' }), 'application/json').then((r) => r.json());
    const la = await send(a.intake_token);
    const lb = await send(b.intake_token);
    expect(la.created).toBe(true);
    expect(lb.created).toBe(true);
    expect(la.leadId).not.toBe(lb.leadId);
    expect((await send(a.intake_token)).leadId).toBe(la.leadId);

    await s.call(s.adminAuth, 'PUT', `/api/projects/${a.id}/mailbox`, mailbox);
    await s.call(s.adminAuth, 'PUT', `/api/projects/${b.id}/mailbox`, { ...mailbox, email: 'sales@northlot.test', imap_user: 'north' });
    await s.call(s.adminAuth, 'POST', `/api/leads/${lb.leadId}/emails`, { subject: 'Hi', text: 'Hello' });
    expect(s.transport.sent.at(-1)!.from).toContain('sales@northlot.test');

    // a reply read from project B's mailbox goes to B's lead only
    await s.services.email.poll(b.id);
    s.transport.inbox.push({ uid: 1, messageId: '<rae1@x>', inReplyTo: null, references: '', fromAddr: 'rae@x.com',
      toAddrs: 'sales@northlot.test', subject: 'Re: Hi', text: 'Thanks', html: null, date: new Date() });
    await s.services.email.poll(b.id);
    const emails = async (id: string) => (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails.length;
    expect(await emails(lb.leadId)).toBe(2);
    expect(await emails(la.leadId)).toBe(0);
  });
});
