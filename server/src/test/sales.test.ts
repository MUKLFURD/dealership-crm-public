import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { ChatRequest } from '../modules/assistant/chat.js';
import { BUILTIN_GUIDES } from '../modules/sales/builtin.js';
import { bookText, splitBook } from '../modules/sales/book-text.js';
import { ACTIVE_CHARS, NOTES_CHARS } from '../modules/sales/service.js';
import { setup, settle } from './helpers.js';

const PROSE = 'Ask the customer what matters most to them before you talk about the price. '.repeat(8);

/** The smallest PDF with one page of text. */
function pdf(lines: string[]): Buffer {
  const text = `BT /F1 12 Tf 40 760 Td 14 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}
const zip = (files: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));

describe('taking the words out of a book', () => {
  it('reads PDF, EPUB in reading order, Word and text files', async () => {
    expect(await bookText('a.pdf', pdf(Array(6).fill('Ask what matters most before the price.')))).toContain('Ask what matters most');
    const epub = await bookText('b.EPUB', zip({
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
      'OEBPS/book.opf': '<package><manifest><item id="two" href="z%20two.xhtml"/><item href="one.xhtml" id="one"/></manifest><spine><itemref idref="two"/><itemref idref="one"/></spine></package>',
      'OEBPS/one.xhtml': `<html><head><title>x</title></head><body><p>LAST ${PROSE}</p></body></html>`,
      'OEBPS/z two.xhtml': `<html><body><h1>FIRST</h1><p>${PROSE}</p></body></html>`,
    }));
    expect(epub.indexOf('FIRST')).toBe(0);
    expect(epub.indexOf('LAST')).toBeGreaterThan(100);
    expect(await bookText('c.docx', zip({ 'word/document.xml': `<w:document><w:p><w:r><w:t>${PROSE}</w:t></w:r></w:p><w:p><w:r><w:t>Q &amp; A</w:t></w:r></w:p></w:document>` }))).toMatch(/price\.\s*\nQ & A$/);
    expect(await bookText('d.txt', Buffer.from(PROSE))).toBe(PROSE.trim());
  });
  it('says what is wrong with a file it cannot use', async () => {
    await expect(bookText('scan.pdf', pdf(['1']))).rejects.toThrow('no readable text');
    await expect(bookText('bad.pdf', Buffer.from('not a pdf'))).rejects.toThrow('could not be opened');
    await expect(bookText('bad.epub', zip({ 'x.html': 'x' }))).rejects.toThrow('could not be opened');
    await expect(bookText('locked.epub', zip({ 'META-INF/encryption.xml': '<CipherReference URI="OEBPS/one.xhtml"/>' }))).rejects.toThrow('copy-protected');
    await expect(bookText('book.mobi', Buffer.from(PROSE))).rejects.toThrow('Upload a PDF');
  });
  it('cuts a long book into parts without losing any words', () => {
    const text = Array.from({ length: 500 }, (_, i) => `Sentence number ${i}.`).join(' ');
    const parts = splitBook(text, 1000);
    expect(parts.every((p) => p.length <= 1001)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(text);
    expect(splitBook('x'.repeat(2500), 1000).join('')).toHaveLength(2500);
  });
});

describe('the library', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  let asked: ChatRequest[] = [];
  let answer: (req: ChatRequest) => string = () => 'NOTES';
  beforeAll(async () => {
    s = await setup({ chat: (req) => { asked.push(req); return answer(req); } });
    s.services.sales.retryDelayMs = 0;
    await admin('PUT', '/api/admin/ai', { provider: 'claude', apiKey: 'sk-test' });
  });
  afterAll(() => s.close());
  const admin = (method: string, url: string, body?: unknown) => s.call(s.adminAuth, method, url, body);
  const list = async () => (await admin('GET', '/api/sales-library')).body.guides as any[];
  const upload = async (name: string, data: Buffer | string, auth = s.adminAuth) => {
    const payload = Buffer.concat([Buffer.from(`--x\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.from(data), Buffer.from('\r\n--x--\r\n')]);
    const r = await s.app.inject({ method: 'POST', url: '/api/sales-library/books', payload, headers: { ...auth, 'content-type': 'multipart/form-data; boundary=x' } });
    return { status: r.statusCode, body: r.json() };
  };
  const emailPrompt = async (instructions = '') => {
    const p = (await admin('GET', '/api/projects')).body.projects[0] ?? (await admin('POST', '/api/projects', { name: 'Wilson Motor' })).body.project;
    const [lead] = await s.sql`select id from leads limit 1`;
    const id = lead?.id ?? (await admin('POST', '/api/leads', { projectId: p.id, channel: 'email', first_name: 'Ben', last_name: 'Cole', email: 'ben@mail.com' })).body.lead.id;
    await settle(s);
    s.provider.calls = [];
    const r = await admin('POST', `/api/leads/${id}/drafts`, { kind: 'first', instructions });
    expect(r.status).toBe(200);
    return s.provider.calls.at(-1)!.user;
  };

  it('comes with the three ready-made guides, on, and every AI email gets them', async () => {
    expect((await list()).map((g) => [g.title, g.active, g.status])).toEqual(BUILTIN_GUIDES.map((b) => [b.title, true, 'ready']));
    const prompt = await emailPrompt('Mention Saturday');
    for (const b of BUILTIN_GUIDES) expect(prompt).toContain(b.notes);
    // what the salesperson asks for comes after it, so it counts more
    expect(prompt.indexOf('Mention Saturday')).toBeGreaterThan(prompt.indexOf('# How to sell'));
  });

  it('leaves out guides that are off, and uses changed text until it is put back', async () => {
    const [carnegie, voss, cardone] = await list();
    await admin('PATCH', `/api/sales-library/${voss.id}`, { active: false });
    await admin('PATCH', `/api/sales-library/${carnegie.id}`, { notes: 'Always thank them for their time.' });
    let prompt = await emailPrompt();
    expect(prompt).not.toContain(BUILTIN_GUIDES[1].notes);
    expect(prompt).toContain('Always thank them for their time.');
    expect((await admin('PATCH', `/api/sales-library/${carnegie.id}`, { notes: '' })).body.guides[0]).toMatchObject({ edited: false, notes: BUILTIN_GUIDES[0].notes });
    for (const g of [carnegie, cardone]) await admin('PATCH', `/api/sales-library/${g.id}`, { active: false });
    prompt = await emailPrompt();
    expect(prompt).not.toContain('# How to sell');
    for (const g of [carnegie, voss, cardone]) await admin('PATCH', `/api/sales-library/${g.id}`, { active: true });
    expect((await admin('DELETE', `/api/sales-library/${voss.id}`)).status).toBe(400);
  });

  it('reads an uploaded book part by part, writes a guide and forgets the book', async () => {
    asked = [];
    answer = (req) => (req.system.startsWith('You write a short guide') ? 'MAIN IDEA: ask first.' : asked.length === 1 ? 'NOTHING' : '- Ask first');
    expect((await upload('My_Sales_Book.txt', PROSE.repeat(200))).status).toBe(200);
    await s.services.sales.idle();
    expect(asked).toHaveLength(3); // two parts and the guide
    expect(asked[2].history[0].content).not.toContain('NOTHING');
    const book = (await list()).at(-1);
    expect(book).toMatchObject({ title: 'My Sales Book', status: 'ready', active: true, builtin: false, notes: 'MAIN IDEA: ask first.', parts: 2, parts_done: 2 });
    expect((await s.sql`select book_text from sales_guides where id = ${book.id}`)[0].book_text).toBeNull();
    expect(await emailPrompt()).toContain('## My Sales Book\nMAIN IDEA: ask first.');
    expect((await admin('DELETE', `/api/sales-library/${book.id}`)).body.guides).toHaveLength(3);
  });

  it('keeps a book the AI could not read, so it can be tried again', async () => {
    answer = () => { throw Object.assign(new Error('limit'), { status: 429 }); };
    await upload('b.txt', PROSE);
    await s.services.sales.idle();
    let book = (await list()).at(-1);
    expect(book).toMatchObject({ status: 'failed', error: expect.stringContaining('out of credit') });
    expect(await emailPrompt()).not.toContain('## b\n');
    answer = () => 'GUIDE';
    await admin('POST', `/api/sales-library/${book.id}/read`);
    await s.services.sales.idle();
    book = (await list()).at(-1);
    expect(book).toMatchObject({ status: 'ready', notes: 'GUIDE' });
    // cut off by a restart
    await s.sql`update sales_guides set status = 'reading' where id = ${book.id}`;
    expect((await list()).at(-1)).toMatchObject({ status: 'failed', error: 'Reading was interrupted' });
    await admin('DELETE', `/api/sales-library/${book.id}`);
  });

  it('does not let the guides that are on grow without end', async () => {
    answer = () => 'x'.repeat(NOTES_CHARS + 500);
    for (let i = 0; i < 4; i++) await upload(`big${i}.txt`, PROSE);
    await s.services.sales.idle();
    const guides = await list();
    expect(guides.filter((g) => g.active).reduce((n, g) => n + g.notes.length, 0)).toBeLessThanOrEqual(ACTIVE_CHARS);
    const off = guides.find((g) => !g.active);
    expect(off).toMatchObject({ status: 'ready' });
    expect((await admin('PATCH', `/api/sales-library/${off.id}`, { active: true })).status).toBe(400);
  });

  it('is for admins, and each workspace has its own', async () => {
    const [{ id: home }] = await s.sql`select id from workspaces order by created_at limit 1`;
    await s.services.core.createUser({ email: 'u@test.com', name: 'Uma', password: 'user-password-1', role: 'user', workspaceId: home });
    const user = await s.login('u@test.com', 'user-password-1');
    expect((await s.call(user, 'GET', '/api/sales-library')).status).toBe(403);
    expect((await upload('x.txt', PROSE, user)).status).toBe(403);
    const [mine] = await list();
    const ws = (await admin('POST', '/api/workspaces', { name: 'Second' })).body.workspace;
    await s.services.core.createUser({ email: 'b@test.com', name: 'Bo', password: 'admin-password-2', role: 'admin', workspaceId: ws.id });
    const other = await s.login('b@test.com', 'admin-password-2');
    const theirs = (await s.call(other, 'GET', '/api/sales-library')).body.guides;
    expect(theirs).toHaveLength(3);
    expect(theirs.map((g: any) => g.id)).not.toContain(mine.id);
    expect((await s.call(other, 'PATCH', `/api/sales-library/${mine.id}`, { active: false })).status).toBe(404);
  });
});
