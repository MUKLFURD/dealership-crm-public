import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, settle } from './helpers.js';
import type { FolderMail } from '../modules/email/transport.js';

let s: Awaited<ReturnType<typeof setup>>;
let p: { id: string; intake_token: string };
const day = 86400_000;
const msg = (uid: number, from: string, to: string, subject: string, o: Partial<FolderMail> = {}): FolderMail => ({
  uid, messageId: `<m${uid}-${subject.replace(/\W/g, '')}@x.com>`, inReplyTo: null, references: '', fromAddr: from, toAddrs: to, subject, text: `${subject} text`, html: null,
  date: new Date(Date.now() - uid * 60_000), fromName: '', seen: false, files: [], ...o });
const own = 'sales@mainst.test';
const list = async (q = '') => (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/mail?${q}`)).body.threads as any[];

beforeEach(async () => {
  s = await setup();
  p = (await s.call(s.adminAuth, 'POST', '/api/projects', { name: 'Main St', dealership: 'Main St' })).body.project;
  await s.call(s.adminAuth, 'PUT', `/api/projects/${p.id}/mailbox`, { from_name: 'Main St', email: own, smtp_host: 'smtp.test', smtp_port: 587, smtp_secure: false,
    smtp_user: 'sales', smtp_pass: 'pw', imap_host: 'imap.test', imap_port: 993, imap_secure: true, imap_user: 'sales', imap_pass: 'pw' });
  await s.call(s.adminAuth, 'PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
});
afterEach(async () => { await s.close(); });

const lead = async (email: string, name = 'Maria Lopez') => {
  const r = await s.app.inject({ method: 'POST', url: `/api/intake/${p.intake_token}`, payload: { name, email } });
  await settle(s);
  return r.json().leadId as string;
};

describe('mail', () => {
  it('copies Inbox and Sent once, groups them by person, and leaves leads alone', async () => {
    const id = await lead('maria@x.com');
    s.transport.folders.inbox = [
      msg(1, 'Bank@Lender.com', own, 'Rates', { fromName: 'Big Bank', files: [{ name: 'rates.pdf', size: 12 }] }),
      msg(2, 'maria@x.com', own, 'Old question', { date: new Date(Date.now() - 20 * day) }),
      msg(3, own, 'vendor@parts.com', 'Our own copy'),
      msg(4, 'old@x.com', own, 'Too old', { date: new Date(Date.now() - 200 * day) }),
    ];
    s.transport.folders.sent = [msg(1, own, 'bank@lender.com', 'Re: Rates', { date: new Date() })];
    expect(await s.services.mail.sync(p.id)).toBe(4);
    expect(await s.services.mail.sync(p.id)).toBe(0);
    const inbox = await list();
    expect(inbox.map((t) => [t.name, t.count, t.unread])).toEqual([['Big Bank', 2, true], ['Maria Lopez', 1, false]]);
    expect(inbox[0]).toMatchObject({ subject: 'Re: Rates', direction: 'out', has_files: true, lead_id: null });
    expect(inbox[1].lead_id).toBe(id);
    expect((await list('view=sent')).map((t) => t.addr)).toEqual(['bank@lender.com', 'vendor@parts.com']);
    expect((await list('q=rates')).map((t) => t.addr)).toEqual(['bank@lender.com']);
    expect(await list('q=100%25')).toEqual([]);
    // old mail does not touch the lead: no emails on it, and the first email still waits on top
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails).toEqual([]);
    expect((await s.call(s.adminAuth, 'GET', `/api/drafts/queue?projectId=${p.id}`)).body.queue).toMatchObject([{ section: 'first' }]);
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/mail`)).body.messages.map((m: any) => m.subject)).toEqual(['Old question']);
    // new mail comes in on the next copy
    s.transport.folders.inbox.push(msg(5, 'new@x.com', own, 'Hello'));
    expect(await s.services.mail.sync(p.id)).toBe(1);
    // files are fetched from the mailbox, always as a download
    const th = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/mail/thread?addr=bank@lender.com`)).body;
    const f = await s.app.inject({ method: 'GET', url: `/api/mail/${th.messages[0].id}/files/0`, headers: s.adminAuth });
    expect(f.body).toBe('file content');
    expect(f.headers['content-disposition']).toContain('attachment');
    expect(f.headers['content-disposition']).toContain('rates.pdf');
  });

  it('the reload button brings in mail that arrived since the last check', async () => {
    const check = () => s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/mail/check`);
    expect((await check()).body).toEqual({ done: true });
    expect(await list()).toEqual([]);
    s.transport.folders.inbox.push(msg(1, 'new@x.com', own, 'Just in'));
    expect((await check()).body).toEqual({ done: true });
    expect((await list()).map((t) => t.addr)).toEqual(['new@x.com']);
  });

  it('a long mailbox is copied newest first, over several rounds, and nothing is skipped', async () => {
    s.transport.folders.inbox = Array.from({ length: 450 }, (_, i) => msg(i + 1, `p${i + 1}@x.com`, own, `Mail ${i + 1}`, { date: new Date(Date.now() - (500 - i) * 60_000) }));
    expect(await s.services.mail.sync(p.id)).toBe(200);
    expect((await list())[0].addr).toBe('p450@x.com');
    s.transport.folders.inbox.push(msg(451, 'late@x.com', own, 'Late', { date: new Date() }));
    expect(await s.services.mail.sync(p.id)).toBe(200);
    expect((await list())[0].addr).toBe('late@x.com');
    expect(await s.services.mail.sync(p.id)).toBe(51);
    expect(await s.services.mail.sync(p.id)).toBe(0);
    expect((await s.sql`select count(distinct addr)::int as n from mailbox_messages`)[0].n).toBe(451);
  });

  it('an email that is on a lead shows once, and deleting it from the CRM takes the copy too', async () => {
    const id = await lead('maria@x.com');
    await s.services.email.poll(p.id);
    const m = msg(1, 'maria@x.com', own, 'Is it there', { files: [{ name: 'license.jpg', size: 9 }] });
    s.transport.inbox.push(m);
    s.transport.folders.inbox.push(m);
    await s.services.email.poll(p.id);
    await settle(s);
    await s.services.mail.sync(p.id);
    expect(await list()).toMatchObject([{ lead_id: id, count: 1, unread: true }]);
    const extra = (await s.call(s.adminAuth, 'GET', `/api/leads/${id}/mail`)).body;
    expect(extra.messages).toEqual([]);
    expect(extra.files[0].files).toEqual([{ name: 'license.jpg', size: 9 }]);
    await s.call(s.adminAuth, 'DELETE', `/api/leads/${id}/emails`);
    expect(await list()).toEqual([]);
  });

  it('star, archive, read and delete for people who are not leads', async () => {
    s.transport.folders.inbox = [msg(1, 'bank@lender.com', own, 'Rates')];
    await s.services.mail.sync(p.id);
    const patch = (b: object) => s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}/mail/thread`, { addr: 'bank@lender.com', ...b });
    await patch({ unread: false, starred: true });
    expect(await list('view=starred')).toMatchObject([{ unread: false, starred: true }]);
    await patch({ archived: true });
    expect(await list()).toEqual([]);
    expect(await list('view=archived')).toMatchObject([{ starred: true }]);
    // they write again: back in the inbox
    s.transport.folders.inbox.push(msg(2, 'bank@lender.com', own, 'New rates'));
    await s.services.mail.sync(p.id);
    expect(await list()).toMatchObject([{ unread: true, count: 2 }]);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/projects/${p.id}/mail/thread?addr=bank@lender.com`)).body.deleted).toBe(2);
    expect(await list()).toEqual([]);
  });

  it('pinned conversations stay on top, for leads and for other people', async () => {
    const id = await lead('maria@x.com');
    s.transport.folders.inbox = [msg(1, 'new@x.com', own, 'Newest'), msg(2, 'bank@lender.com', own, 'Rates'), msg(3, 'maria@x.com', own, 'Oldest')];
    await s.services.mail.sync(p.id);
    const order = async () => (await list()).map((t) => t.addr);
    expect(await order()).toEqual(['new@x.com', 'bank@lender.com', 'maria@x.com']);
    const pin = (pinned: boolean) => s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}/mail/thread`, { addr: 'bank@lender.com', pinned });
    await pin(true);
    await s.call(s.adminAuth, 'PATCH', `/api/leads/${id}/conversation`, { pinned: true });
    expect(await order()).toEqual(['bank@lender.com', 'maria@x.com', 'new@x.com']);
    // other marks leave the pin alone
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${p.id}/mail/thread`, { addr: 'bank@lender.com', starred: true });
    expect((await list())[0]).toMatchObject({ addr: 'bank@lender.com', pinned: true, starred: true });
    await pin(false);
    expect(await order()).toEqual(['maria@x.com', 'new@x.com', 'bank@lender.com']);
  });

  it('writes to anyone; an email to a lead goes on the lead', async () => {
    const id = await lead('maria@x.com');
    s.transport.folders.inbox = [msg(1, 'bank@lender.com', own, 'Rates')];
    await s.services.mail.sync(p.id);
    const send = async (fields: Record<string, string>, file = '') => {
      const b = 'xxBOUNDxx';
      const payload = Object.entries(fields).map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('')
        + (file ? `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: application/pdf\r\n\r\nPDF\r\n` : '') + `--${b}--\r\n`;
      return s.app.inject({ method: 'POST', url: `/api/projects/${p.id}/mail`, payload, headers: { ...s.adminAuth, 'content-type': `multipart/form-data; boundary=${b}` } });
    };
    const th = (await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/mail/thread?addr=bank@lender.com`)).body;
    const r = await send({ to: 'Bank@lender.com', subject: 'Re: Rates', html: '<b>Thanks</b><script>x()</script>', replyToId: th.messages[0].id }, 'deal.pdf');
    expect(r.json()).toEqual({ key: 'bank@lender.com', leadId: null });
    expect(s.transport.sent[0]).toMatchObject({ to: 'bank@lender.com', bcc: own, inReplyTo: '<m1-Rates@x.com>' });
    expect(s.transport.sent[0].html).toContain('<b>Thanks</b>');
    expect(s.transport.sent[0].html).not.toContain('script');
    expect(s.transport.sent[0].attachments!.map((a) => a.filename)).toEqual(['deal.pdf']);
    // its hidden copy in the Inbox is recognised, not shown twice
    s.transport.folders.inbox.push(msg(2, own, 'bank@lender.com', 'Re: Rates', { messageId: '<out-1@crm.test>' }));
    await s.services.mail.sync(p.id);
    expect(await list()).toMatchObject([{ count: 2 }]);
    expect((await send({ to: 'maria@x.com', subject: 'Hi', html: 'Hello Maria' })).json()).toEqual({ key: id, leadId: id });
    expect((await s.call(s.adminAuth, 'GET', `/api/leads/${id}/emails`)).body.emails).toHaveLength(1);
    expect((await send({ to: 'nope', subject: 'Hi', html: 'x' })).statusCode).toBe(400);
    expect((await send({ to: 'a@x.com', subject: 'Hi', html: '<br>' })).statusCode).toBe(400);
    expect(s.transport.sent).toHaveLength(2);
  });

  it('keeps emails someone started: only theirs, one per conversation, files included, gone once sent', async () => {
    const id = await lead('maria@x.com');
    const url = `/api/projects/${p.id}/mail/drafts`;
    const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const put = (n: number, b: object, auth = s.adminAuth) => s.call(auth, 'PUT', `${url}/${uid(n)}`, b);
    const mine = async (auth = s.adminAuth) => (await s.call(auth, 'GET', url)).body.drafts as any[];
    const multipart = (parts: string) => ({ payload: `--xxB\r\n${parts}\r\n--xxB--\r\n`, headers: { ...s.adminAuth, 'content-type': 'multipart/form-data; boundary=xxB' } });

    expect((await put(1, { to: 'bank@', subject: '', html: '<b>Half</b> an email<script>x()</script>' })).status).toBe(200);
    await put(2, { leadId: id, html: 'Hi Maria' });
    await put(3, { leadId: id, html: 'Hi Maria, again' }); // the same reply box in another tab
    await put(4, { threadAddr: 'Vendor@parts.com', to: 'vendor@parts.com', subject: 'Re: Parts', html: 'Ok' });
    await put(1, { to: 'bank@lender.com', subject: 'Rates', html: '<b>Half</b> an email<script>x()</script>' });
    expect((await mine()).map((d) => [d.id, d.name, d.snippet])).toEqual([
      [uid(1), 'bank@lender.com', 'Half an email'], [uid(4), 'vendor@parts.com', 'Ok'], [uid(3), 'Maria Lopez', 'Hi Maria, again']]);
    expect((await mine())[0].html).toBe('<b>Half</b> an email');

    // a colleague in the same project neither sees nor changes them
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'in@test.com', name: 'In', password: 'user-password-1', role: 'user', projectIds: [p.id] });
    const other = await s.login('in@test.com', 'user-password-1');
    expect(await mine(other)).toEqual([]);
    expect((await put(1, { html: 'mine now' }, other)).status).toBe(404);
    await s.call(other, 'DELETE', `${url}/${uid(1)}`);
    expect(await mine()).toHaveLength(3);

    // files are kept with it, and go out with it
    const up = await s.app.inject({ method: 'POST', url: `${url}/${uid(1)}/files`,
      ...multipart('Content-Disposition: form-data; name="file"; filename="deal.pdf"\r\nContent-Type: application/pdf\r\n\r\nPDF') });
    expect(up.json().files).toMatchObject([{ name: 'deal.pdf', size: 3 }]);
    const send = (fileIds: string) => s.app.inject({ method: 'POST', url: `/api/projects/${p.id}/mail`, ...multipart(
      Object.entries({ to: 'bank@lender.com', subject: 'Rates', html: 'Done', draftId: uid(1), fileIds })
        .map(([k, v]) => `Content-Disposition: form-data; name="${k}"\r\n\r\n${v}`).join('\r\n--xxB\r\n')) });
    // a file that is missing stops the email instead of going out without it
    expect((await send(uid(9))).statusCode).toBe(400);
    expect(s.transport.sent).toHaveLength(0);
    expect((await send((await mine())[0].files[0].id)).statusCode).toBe(200);
    expect(s.transport.sent[0].attachments!.map((a) => [a.filename, a.content.toString()])).toEqual([['deal.pdf', 'PDF']]);
    expect((await mine()).map((d) => d.id)).toEqual([uid(4), uid(3)]);
    expect((await s.call(s.adminAuth, 'DELETE', `${url}/${uid(1)}`)).status).toBe(200); // already gone
  });

  it('people outside the project cannot read or send its mail', async () => {
    s.transport.folders.inbox = [msg(1, 'bank@lender.com', own, 'Rates', { files: [{ name: 'a.pdf', size: 1 }] })];
    await s.services.mail.sync(p.id);
    const mid = (await s.sql`select id from mailbox_messages`)[0].id;
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'out@test.com', name: 'Out', password: 'user-password-1', role: 'user', projectIds: [] });
    const auth = await s.login('out@test.com', 'user-password-1');
    for (const [m, u, b] of [['GET', `/api/projects/${p.id}/mail`], ['GET', `/api/projects/${p.id}/mail/thread?addr=bank@lender.com`],
      ['PATCH', `/api/projects/${p.id}/mail/thread`, { addr: 'bank@lender.com', starred: true }], ['DELETE', `/api/projects/${p.id}/mail/thread?addr=bank@lender.com`],
      ['GET', `/api/projects/${p.id}/mail/drafts`], ['PUT', `/api/projects/${p.id}/mail/drafts/${mid}`, {}],
      ['POST', `/api/projects/${p.id}/mail/check`], ['POST', `/api/projects/${p.id}/mail`]] as const) {
      expect((await s.call(auth, m, u, b)).status, `${m} ${u}`).toBe(403);
    }
    expect((await s.call(auth, 'GET', `/api/mail/${mid}/files/0`)).status).toBe(404);
  });
});
