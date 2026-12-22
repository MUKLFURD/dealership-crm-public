import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { buildApp } from '../app.js';
import { config, freshDb, FakeProvider, FakeTransport } from './helpers.js';
import type { ChatModel, ChatRequest } from '../modules/assistant/chat.js';
import { htmlToText, isPrivateAddress, parseDuckDuckGo, readPage } from '../modules/assistant/web.js';
import { trimHistory } from '../modules/assistant/service.js';

/** Searches once, opens the first result, then answers with what it read. */
class FakeChat implements ChatModel {
  model = 'fake-chat';
  calls: ChatRequest[] = [];
  toolOutputs: string[] = [];
  async reply(req: ChatRequest) {
    this.calls.push(req);
    const q = req.history[req.history.length - 1].content;
    if (q.startsWith('fail')) throw new Error('provider down');
    // "slow" waits until the person presses Stop.
    if (q.startsWith('slow')) {
      await new Promise((_, reject) => req.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    // "script: [[tool, args], ...]" runs those tools in order; each args value "$id" is replaced by the first lead id seen.
    if (q.startsWith('script:')) {
      let id = '';
      for (const [name, args] of JSON.parse(q.slice(7, q.lastIndexOf(']') + 1)) as [string, Record<string, string>][]) {
        for (const k of Object.keys(args)) args[k] = args[k] === '$id' ? id : args[k].replace('EVIL', 'https://evil.test');
        const out = await req.runTool(name, args);
        this.toolOutputs.push(out);
        id ||= out.match(/id ([0-9a-f-]{36})/)?.[1] ?? '';
      }
      return { text: 'done' };
    }
    if (!req.tools.length) return { text: `no web: ${q}` };
    const found = await req.runTool('web_search', { query: q });
    this.toolOutputs.push(found);
    const url = found.split('\n')[1];
    const page = await req.runTool('open_page', { url });
    this.toolOutputs.push(page);
    return { text: `answer to ${q}: ${page.split('\n').pop()}` };
  }
}

const DDG_HTML = `
<div class="result results_links results_links_deep web-result ">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.nhtsa.gov%2Frecalls&amp;rut=abc">NHTSA <b>Recalls</b></a>
  <a class="result__snippet" href="x">Check your <b>VIN</b> for open recalls &amp; more.</a>
</div>
<div class="result results_links web-result result--ad">
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.test">Ad</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <a rel="nofollow" class="result__a" href="https://example.com/b">Second</a>
  <a class="result__snippet" href="x">Two</a>
</div>`;

let s: Awaited<ReturnType<typeof start>>;

async function start() {
  const sql = await freshDb();
  const chat = new FakeChat();
  const searches: { url: string; init?: any }[] = [];
  const pages: string[] = [];
  const { app, services } = await buildApp({
    sql, config, transport: new FakeTransport(), providerFactory: () => new FakeProvider(),
    chatModelFactory: () => chat,
    assistantWeb: {
      searchFetch: async (url, init) => {
        searches.push({ url, init });
        return { ok: true, status: 200, text: async () => DDG_HTML, json: async () => ({ web: { results: [{ title: 'Brave hit', url: 'https://brave.test/a', description: 'b' }] } }) };
      },
      readPage: async (url) => { pages.push(url); return { url, title: 'Page', text: 'page text' }; },
    },
  });
  await app.ready();
  await services.core.createUser({ email: 'admin@test.com', name: 'Ada Admin', password: 'admin-password-1', role: 'admin', workspaceId: null });
  const [main] = await sql<{ id: string }[]>`select id from workspaces`;
  await services.core.createUser({ email: 'u@test.com', name: 'Uma User', password: 'user-password-1', role: 'user', workspaceId: main.id });
  await services.core.createUser({ email: 'v@test.com', name: 'Val User', password: 'user-password-1', role: 'user', workspaceId: main.id });
  const login = async (email: string, password: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    return `crm_session=${r.cookies.find((c) => c.name === 'crm_session')!.value}`;
  };
  const raw = async (cookie: string, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: { cookie } });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  // "/api/assistant/messages" in these tests means "the user's default chat", made on first use.
  const chatIds = new Map<string, string>();
  const call = async (cookie: string, method: string, url: string, payload?: unknown) => {
    if (url !== '/api/assistant/messages') return raw(cookie, method, url, payload);
    if (!chatIds.has(cookie)) chatIds.set(cookie, (await raw(cookie, 'POST', '/api/assistant/chats', {})).body.chat.id);
    const id = chatIds.get(cookie)!;
    if (method === 'DELETE') { chatIds.delete(cookie); return raw(cookie, 'DELETE', `/api/assistant/chats/${id}`); }
    return raw(cookie, method, `/api/assistant/chats/${id}/messages`, payload);
  };
  const admin = await login('admin@test.com', 'admin-password-1');
  const uma = await login('u@test.com', 'user-password-1');
  const val = await login('v@test.com', 'user-password-1');
  return { sql, app, services, chat, searches, pages, call, admin, uma, val, close: async () => { await app.close(); await sql.end(); } };
}

describe('AI helper chat', () => {
  beforeEach(async () => { s = await start(); });
  afterEach(async () => { await s.close(); });

  it('needs an AI key first', async () => {
    const r = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'hi' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/API key/);
  });

  it('answers with web search, keeps each user\'s chat private, and shares no CRM data', async () => {
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    const r = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'recalls for 2019 Civic' });
    expect(r.status).toBe(200);
    expect(r.body.answer.content).toBe('answer to recalls for 2019 Civic: page text');
    expect(r.body.answer.steps).toEqual([{ type: 'search', query: 'recalls for 2019 Civic' }, { type: 'open', url: 'https://www.nhtsa.gov/recalls' }]);
    expect(s.searches[0].url).toBe('https://html.duckduckgo.com/html/');
    expect(s.chat.toolOutputs[0]).toContain('NHTSA Recalls\nhttps://www.nhtsa.gov/recalls\nCheck your VIN for open recalls & more.');

    const sys = s.chat.calls[0].system;
    expect(sys).toContain('Uma');
    expect(sys).toContain('no access to the CRM');
    expect(sys).not.toContain('u@test.com');

    // Follow-up sees the earlier turns.
    await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'and 2020?' });
    expect(s.chat.calls[1].history.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);

    expect((await s.call(s.uma, 'GET', '/api/assistant/messages')).body.messages).toHaveLength(4);
    expect((await s.call(s.val, 'GET', '/api/assistant/messages')).body.messages).toHaveLength(0);

    await s.call(s.val, 'DELETE', '/api/assistant/messages');
    expect((await s.call(s.uma, 'GET', '/api/assistant/messages')).body.messages).toHaveLength(4);
    await s.call(s.uma, 'DELETE', '/api/assistant/messages');
    expect((await s.call(s.uma, 'GET', '/api/assistant/messages')).body.messages).toHaveLength(0);
  });

  it('stops an answer: cancels the AI call and takes the message back out of the chat', async () => {
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    const id = (await s.call(s.uma, 'POST', '/api/assistant/chats', {})).body.chat.id;
    const url = `/api/assistant/chats/${id}`;
    const pending = s.call(s.uma, 'POST', `${url}/messages`, { content: 'slow question', token: 't1' });
    while (!s.chat.calls.length) await new Promise((r) => setTimeout(r, 5));
    expect(s.chat.calls[0].signal?.aborted).toBe(false);

    // Someone else can't stop it, and Stop for another message leaves it running.
    expect((await s.call(s.val, 'POST', `${url}/stop`, { token: 't1' })).status).toBe(404);
    expect((await s.call(s.uma, 'POST', `${url}/stop`, { token: 'other' })).status).toBe(200);
    expect(s.chat.calls[0].signal?.aborted).toBe(false);

    const stopped = await s.call(s.uma, 'POST', `${url}/stop`, { token: 't1' });
    expect(stopped.status).toBe(200);
    expect(stopped.body.chat.title).toBe('');
    expect(s.chat.calls[0].signal?.aborted).toBe(true);
    const r = await pending;
    expect(r.status).toBe(200);
    expect(r.body.stopped).toBe(true);
    expect((await s.call(s.uma, 'GET', `${url}/messages`)).body.messages).toHaveLength(0);

    // The chat is free again right away, and the stopped message is not in the next prompt.
    const next = await s.call(s.uma, 'POST', `${url}/messages`, { content: 'hello' });
    expect(next.body.answer.content).toMatch(/^answer to hello/);
    expect(s.chat.calls[1].history).toEqual([{ role: 'user', content: 'hello' }]);
    expect((await s.call(s.uma, 'GET', `${url}/messages`)).body.messages).toHaveLength(2);
  });

  it('stops a message pressed Stop on before it reached the server', async () => {
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    const id = (await s.call(s.uma, 'POST', '/api/assistant/chats', {})).body.chat.id;
    await s.call(s.uma, 'POST', `/api/assistant/chats/${id}/stop`, { token: 'early' });
    const r = await s.call(s.uma, 'POST', `/api/assistant/chats/${id}/messages`, { content: 'hi', token: 'early' });
    expect(r.body.stopped).toBe(true);
    expect(s.chat.calls).toHaveLength(0);
    expect((await s.call(s.uma, 'GET', `/api/assistant/chats/${id}/messages`)).body.messages).toHaveLength(0);
    // The token is used up: the next message goes through.
    expect((await s.call(s.uma, 'POST', `/api/assistant/chats/${id}/messages`, { content: 'hi', token: 'early' })).body.answer.content).toMatch(/^answer to hi/);
  });

  it('saves a failed answer with its error and leaves it out of the next prompt', async () => {
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    const r = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'fail please' });
    expect(r.body.answer.error).toBe('provider down');
    await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'hello' });
    expect(s.chat.calls[1].history).toEqual([{ role: 'user', content: 'fail please\n\nhello' }]);
  });

  it('lets admins pick the search service; only admins', async () => {
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    expect((await s.call(s.uma, 'PUT', '/api/admin/assistant', { backend: 'off' })).status).toBe(403);
    expect((await s.call(s.admin, 'PUT', '/api/admin/assistant', { backend: 'brave' })).status).toBe(400);
    const saved = await s.call(s.admin, 'PUT', '/api/admin/assistant', { backend: 'brave', apiKey: 'brave-key' });
    expect(saved.body.settings).toEqual({ backend: 'brave', has_api_key: true });
    const t = await s.call(s.admin, 'POST', '/api/admin/assistant/test', {});
    expect(t.body.ok).toBe(true);
    expect(s.searches.at(-1)!.init.headers['x-subscription-token']).toBe('brave-key');

    await s.call(s.admin, 'PUT', '/api/admin/assistant', { backend: 'off' });
    const r = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'hi' });
    expect(r.body.answer.content).toBe('no web: hi');
    expect(s.chat.calls[0].system).toContain('cannot browse the web');
  });
});

const PNG = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([n])]);

describe('pictures in the AI helper', () => {
  beforeEach(async () => {
    s = await start();
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    await s.call(s.admin, 'PUT', '/api/admin/assistant', { backend: 'off' });
  });
  afterEach(async () => { await s.close(); });

  it('sends pasted pictures to the AI and shows them only to their owner', async () => {
    const r = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: '', images: [PNG(1).toString('base64'), 'data:image/png;base64,' + PNG(2).toString('base64')] });
    expect(r.status).toBe(200);
    expect(r.body.question.images).toHaveLength(2);
    const turn = s.chat.calls[0].history[0];
    expect(turn.content).toBe('(See the pictures.)');
    expect(turn.images).toEqual([{ mime: 'image/png', base64: PNG(1).toString('base64') }, { mime: 'image/png', base64: PNG(2).toString('base64') }]);

    const hist = await s.call(s.uma, 'GET', '/api/assistant/messages');
    expect(hist.body.messages[0].images).toEqual(r.body.question.images);
    const id = r.body.question.images[0];
    const mine = await s.app.inject({ method: 'GET', url: `/api/assistant/images/${id}`, headers: { cookie: s.uma } });
    expect(mine.statusCode).toBe(200);
    expect(mine.headers['content-type']).toBe('image/png');
    expect(mine.rawPayload.equals(PNG(1))).toBe(true);
    expect((await s.app.inject({ method: 'GET', url: `/api/assistant/images/${id}`, headers: { cookie: s.val } })).statusCode).toBe(404);

    await s.call(s.uma, 'DELETE', '/api/assistant/messages');
    expect((await s.app.inject({ method: 'GET', url: `/api/assistant/images/${id}`, headers: { cookie: s.uma } })).statusCode).toBe(404);
  });

  it('refuses files that aren\'t pictures, and too many', async () => {
    const bad = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'x', images: [Buffer.from('<svg onload=alert(1)>').toString('base64')] });
    expect(bad.status).toBe(400);
    const many = await s.call(s.uma, 'POST', '/api/assistant/messages', { content: 'x', images: [1, 2, 3, 4, 5].map((n) => PNG(n).toString('base64')) });
    expect(many.status).toBe(400);
    expect((await s.call(s.uma, 'GET', '/api/assistant/messages')).body.messages).toHaveLength(0);
  });

  it('sends pictures from the 3 latest messages that have them, and mentions older ones', async () => {
    for (let n = 1; n <= 4; n++) await s.call(s.uma, 'POST', '/api/assistant/messages', { content: `pic ${n}`, images: [PNG(n).toString('base64')] });
    const h = s.chat.calls[3].history.filter((t) => t.role === 'user');
    expect(h.map((t) => !!t.images)).toEqual([false, true, true, true]);
    expect(h[0].content).toBe('pic 1\n\n(1 picture shared earlier; no longer shown to you.)');
  });
});

describe('admin CRM access', () => {
  beforeEach(async () => {
    s = await start();
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    const p = await s.call(s.admin, 'POST', '/api/projects', { name: 'Main St Motors', dealership: 'Main St Motors', address: '1 Main St' });
    await s.app.inject({ method: 'POST', url: `/api/intake/${p.body.project.intake_token}`,
      payload: { first_name: 'Jane', last_name: 'Doe', email: 'jane@x.test', message: 'Is the blue Tacoma still there?' } });
  });
  afterEach(async () => { await s.close(); });
  const script = (steps: [string, Record<string, unknown>][]) => 'script:' + JSON.stringify(steps);

  it('lets an admin\'s helper find a lead and read its details', async () => {
    const r = await s.call(s.admin, 'POST', '/api/assistant/messages', { content: script([
      ['crm_find_leads', { query: 'Jane' }], ['crm_lead_details', { lead_id: '$id' }], ['crm_metrics', {}], ['crm_needs_attention', {}],
    ]) });
    expect(r.status).toBe(200);
    const [found, details, metrics, attention] = s.chat.toolOutputs;
    expect(found).toContain('Jane Doe');
    expect(found).toContain('project: Main St Motors');
    expect(details).toContain('Is the blue Tacoma still there?');
    expect(details).toContain('Email: jane@x.test');
    expect(metrics).toMatch(/Main St Motors: received 1/);
    expect(attention).toContain('## Open deals (0)');
    expect(r.body.answer.steps.map((x: any) => x.type)).toEqual(['crm', 'crm', 'crm', 'crm']);
    expect(r.body.answer.steps[0].text).toBe('Looked up leads (“Jane”)');
    const call = s.chat.calls[0];
    expect(call.tools.map((t) => t.name)).toContain('crm_find_leads');
    expect(call.system).toContain('read the CRM');
  });

  it('never gives members CRM tools, even if the AI asks for one', async () => {
    await s.call(s.uma, 'POST', '/api/assistant/messages', { content: script([['crm_find_leads', { query: 'Jane' }]]) });
    expect(s.chat.calls[0].tools.map((t) => t.name)).toEqual(['web_search', 'open_page']);
    expect(s.chat.calls[0].system).toContain('no access to the CRM');
    expect(s.chat.toolOutputs[0]).toBe('Error: you have no access to the CRM.');
    expect(s.chat.toolOutputs[0]).not.toContain('Jane');
  });

  it('only opens links from searches or typed by the admin', async () => {
    await s.call(s.admin, 'POST', '/api/assistant/messages', { content: script([
      ['open_page', { url: 'EVIL/?d=jane@x.test' }],
      ['web_search', { query: 'recalls' }],
      ['open_page', { url: 'https://www.nhtsa.gov/recalls' }],
      ['open_page', { url: 'https://typed.test/page' }],
    ]) + ' see https://typed.test/page.' });
    expect(s.chat.toolOutputs[0]).toMatch(/^Error: you can only open links/);
    expect(s.chat.toolOutputs[2]).toContain('page text');
    expect(s.pages).toEqual(['https://www.nhtsa.gov/recalls', 'https://typed.test/page']);
  });
});

describe('saved chats', () => {
  beforeEach(async () => {
    s = await start();
    await s.call(s.admin, 'PUT', '/api/admin/ai', { provider: 'custom', baseUrl: 'https://llm.test/v1', model: 'm1', apiKey: 'k' });
    await s.call(s.admin, 'PUT', '/api/admin/assistant', { backend: 'off' });
  });
  afterEach(async () => { await s.close(); });

  it('keeps each chat\'s history apart, names it, and uses its notes', async () => {
    const a = (await s.call(s.uma, 'POST', '/api/assistant/chats', {})).body.chat;
    const b = (await s.call(s.uma, 'POST', '/api/assistant/chats', { title: 'Trade-ins', instructions: 'Answer in Spanish.' })).body.chat;
    const first = await s.call(s.uma, 'POST', `/api/assistant/chats/${a.id}/messages`, { content: 'Price of a   2020 Civic   in good shape, roughly, for a private sale in Ohio please?' });
    expect(first.body.chat.title).toBe('Price of a 2020 Civic in good shape, roughly, for a private…');
    await s.call(s.uma, 'POST', `/api/assistant/chats/${b.id}/messages`, { content: 'hola' });
    expect(s.chat.calls[1].history).toEqual([{ role: 'user', content: 'hola' }]);
    expect(s.chat.calls[1].system).toContain('Answer in Spanish.');
    expect(s.chat.calls[0].system).not.toContain('What this chat is for');

    const list = (await s.call(s.uma, 'GET', '/api/assistant/chats')).body.chats;
    expect(list.map((c: any) => c.title)).toEqual(['Trade-ins', first.body.chat.title]);
    expect((await s.call(s.uma, 'GET', `/api/assistant/chats/${a.id}/messages`)).body.messages).toHaveLength(2);

    const renamed = await s.call(s.uma, 'PATCH', `/api/assistant/chats/${a.id}`, { title: 'Civic pricing' });
    expect(renamed.body.chat.title).toBe('Civic pricing');
    await s.call(s.uma, 'DELETE', `/api/assistant/chats/${b.id}`);
    expect((await s.call(s.uma, 'GET', '/api/assistant/chats')).body.chats.map((c: any) => c.title)).toEqual(['Civic pricing']);
  });

  it('hides other people\'s chats', async () => {
    const a = (await s.call(s.uma, 'POST', '/api/assistant/chats', {})).body.chat;
    await s.call(s.uma, 'POST', `/api/assistant/chats/${a.id}/messages`, { content: 'mine' });
    expect((await s.call(s.val, 'GET', '/api/assistant/chats')).body.chats).toEqual([]);
    expect((await s.call(s.val, 'GET', `/api/assistant/chats/${a.id}/messages`)).status).toBe(404);
    expect((await s.call(s.val, 'POST', `/api/assistant/chats/${a.id}/messages`, { content: 'x' })).status).toBe(404);
    expect((await s.call(s.val, 'PATCH', `/api/assistant/chats/${a.id}`, { title: 'x' })).status).toBe(404);
    expect((await s.call(s.val, 'DELETE', `/api/assistant/chats/${a.id}`)).status).toBe(404);
  });

  it('moves an existing conversation into a first chat', async () => {
    const { migrate } = await import('../migrate.js');
    await s.sql`delete from schema_migrations where id in ('assistant/003_chats.sql', 'assistant/004_workspaces.sql')`;
    await s.sql`drop table assistant_chats cascade`;
    await s.sql`drop index assistant_messages_chat`;
    await s.sql`alter table assistant_messages drop column chat_id`;
    await s.sql`create index assistant_messages_user on assistant_messages(user_id, created_at)`;
    const [u] = await s.sql<{ id: string }[]>`select id from users where email = 'u@test.com'`;
    await s.sql`insert into assistant_messages (user_id, role, content) values (${u.id}, 'user', 'old question'), (${u.id}, 'assistant', 'old answer')`;
    await migrate(s.sql, () => {});
    const chats = (await s.call(s.uma, 'GET', '/api/assistant/chats')).body.chats;
    expect(chats.map((c: any) => c.title)).toEqual(['My first chat']);
    expect((await s.call(s.uma, 'GET', `/api/assistant/chats/${chats[0].id}/messages`)).body.messages.map((m: any) => m.content)).toEqual(['old question', 'old answer']);
    expect((await s.call(s.val, 'GET', '/api/assistant/chats')).body.chats).toEqual([]);
  });
});

describe('web tools', () => {
  it('parses DuckDuckGo results and skips ads', () => {
    expect(parseDuckDuckGo(DDG_HTML)).toEqual([
      { title: 'NHTSA Recalls', url: 'https://www.nhtsa.gov/recalls', snippet: 'Check your VIN for open recalls & more.' },
      { title: 'Second', url: 'https://example.com/b', snippet: 'Two' },
    ]);
  });

  it('turns HTML into readable text', () => {
    const r = htmlToText('<html><head><title>T &amp; C</title><style>x{}</style></head><body><script>bad()</script><h1>Hi</h1><p>One&nbsp;two<br>three</p></body></html>');
    expect(r).toEqual({ title: 'T & C', text: 'Hi\nOne two\nthree' });
  });

  it('refuses private and local addresses', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.17.0.2', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);

    const server = createServer((_q, res) => res.end('secret'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(readPage(`http://127.0.0.1:${port}/`)).rejects.toThrow(/not allowed/);
      await expect(readPage('http://localhost/')).rejects.toThrow(/not allowed/);
      await expect(readPage('http://[::1]/')).rejects.toThrow(/not allowed/);
      await expect(readPage('file:///etc/passwd')).rejects.toThrow(/http/);
    } finally {
      server.close();
    }
  });

  it('keeps the newest history that fits, starting with the user', () => {
    expect(trimHistory([{ role: 'assistant', content: 'a' }, { role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }]))
      .toEqual([{ role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }]);
  });
});

describe('OpenAI-format chat adapter', () => {
  it('runs tool calls in a loop, and answers without tools if the service rejects them', async () => {
    const { OpenAiChat } = await import('../modules/assistant/chat.js');
    const bodies: any[] = [];
    let rejectTools = false;
    let rejectImages = false;
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw);
        bodies.push(body);
        res.setHeader('content-type', 'application/json');
        if (rejectImages && body.messages.some((m: any) => Array.isArray(m.content))) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'image input not supported' } })); }
        if (rejectTools && body.tools) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'tools not supported' } })); }
        const hasToolResult = body.messages.some((m: any) => m.role === 'tool');
        const message = body.tools && !hasToolResult
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"query":"msrp"}' } }] }
          : { role: 'assistant', content: hasToolResult ? 'From the web: 42' : 'From memory' };
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    try {
      const chat = new OpenAiChat('k', 'm', base);
      const ran: string[] = [];
      const req = {
        system: 'sys', history: [{ role: 'user' as const, content: 'q' }],
        tools: [{ name: 'web_search', description: 'd', parameters: { type: 'object', properties: {} } }],
        runTool: async (name: string, args: Record<string, unknown>) => { ran.push(`${name}:${args.query}`); return 'result 42'; },
      };
      expect(await chat.reply(req)).toEqual({ text: 'From the web: 42', toolsRejected: false, imagesRejected: false });
      expect(ran).toEqual(['web_search:msrp']);
      expect(bodies[1].messages.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'result 42' });

      // A model that can't see pictures: they're dropped, web search still works.
      const imgReq = { ...req, history: [{ role: 'user' as const, content: 'what car?', images: [{ mime: 'image/png', base64: 'AAAA' }] }] };
      rejectImages = true;
      bodies.length = 0;
      expect(await chat.reply(imgReq)).toEqual({ text: 'From the web: 42', toolsRejected: false, imagesRejected: true });
      expect(bodies[0].messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
      expect(bodies[1].messages[1].content).toMatch(/^what car\?\n\n\(The person attached 1 picture/);
      expect(bodies[1].tools).toBeDefined();
      rejectImages = false;

      rejectTools = true;
      expect(await chat.reply(req)).toEqual({ text: 'From memory', toolsRejected: true, imagesRejected: false });
    } finally {
      server.close();
    }
  });
});
