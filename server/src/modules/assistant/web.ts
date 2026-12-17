import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import zlib from 'node:zlib';

export interface SearchResult { title: string; url: string; snippet: string }
export interface Page { url: string; title: string; text: string }

/** Where web searches go. `duckduckgo` needs no key; Brave and Tavily need one. */
export type SearchBackend = 'duckduckgo' | 'brave' | 'tavily' | 'off';
export const SEARCH_BACKENDS: SearchBackend[] = ['duckduckgo', 'brave', 'tavily', 'off'];

/** Minimal fetch shape, so tests can stand in for the search services. */
export type SearchFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<any> }>;

/** Reads a web page as plain text. Swappable in tests. */
export type PageReader = (url: string) => Promise<Page>;

const UA = 'Mozilla/5.0 (compatible; DealershipCRM-Helper/1.0)';
const MAX_RESULTS = 6;
export const MAX_PAGE_CHARS = 12_000;

export class WebSearchError extends Error {}

export async function search(
  backend: SearchBackend, apiKey: string, query: string, fetchFn: SearchFetch = fetch as unknown as SearchFetch,
): Promise<SearchResult[]> {
  const q = query.trim().slice(0, 400);
  if (!q) return [];
  if (backend === 'off') throw new WebSearchError('Web search is turned off');
  if (backend === 'brave') {
    const r = await fetchFn(`https://api.search.brave.com/res/v1/web/search?count=${MAX_RESULTS}&q=${encodeURIComponent(q)}`, {
      headers: { accept: 'application/json', 'x-subscription-token': apiKey },
    });
    if (!r.ok) throw new WebSearchError(`Brave search failed (${r.status})`);
    const j = await r.json();
    return ((j?.web?.results ?? []) as any[]).slice(0, MAX_RESULTS)
      .map((x) => ({ title: stripTags(String(x.title ?? '')), url: String(x.url ?? ''), snippet: stripTags(String(x.description ?? '')) }))
      .filter((x) => x.url);
  }
  if (backend === 'tavily') {
    const r = await fetchFn('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: q, max_results: MAX_RESULTS }),
    });
    if (!r.ok) throw new WebSearchError(`Tavily search failed (${r.status})`);
    const j = await r.json();
    return ((j?.results ?? []) as any[]).slice(0, MAX_RESULTS)
      .map((x) => ({ title: String(x.title ?? ''), url: String(x.url ?? ''), snippet: String(x.content ?? '').slice(0, 500) }))
      .filter((x) => x.url);
  }
  const r = await fetchFn('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
    body: `q=${encodeURIComponent(q)}`,
  });
  if (!r.ok) throw new WebSearchError(`DuckDuckGo search failed (${r.status})`);
  const results = parseDuckDuckGo(await r.text());
  if (!results.length) throw new WebSearchError('DuckDuckGo returned no results (it may be blocking the server; an admin can switch to Brave or Tavily)');
  return results;
}

/** Pulls results out of DuckDuckGo's no-JavaScript results page. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1);
  for (const b of blocks) {
    const a = b.match(/<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    let url = decodeEntities(a[1]);
    const redirect = url.match(/[?&]uddg=([^&]+)/);
    if (redirect) url = decodeURIComponent(redirect[1]);
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue; // ads
    const snip = b.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/);
    out.push({ title: stripTags(a[2]), url, snippet: snip ? stripTags(snip[1]) : '' });
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}

// ---- reading pages ----

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

/** True for addresses on this server or its private network (the database, Docker, the cloud metadata service). */
export function isPrivateAddress(ip: string): boolean {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) ip = mapped[1];
  const family = isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** DNS lookup that refuses private addresses, checked at connect time so a DNS trick can't slip past. */
function safeLookup(hostname: string, options: any, cb: any) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return cb(err);
    const bad = addresses.find((a) => isPrivateAddress(a.address));
    if (bad || !addresses.length) return cb(new WebSearchError('That address is not allowed'));
    if (options?.all) return cb(null, addresses);
    cb(null, addresses[0].address, addresses[0].family);
  });
}

const MAX_BYTES = 2 * 1024 * 1024;

function getOnce(url: URL): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.get(url, {
      lookup: safeLookup as any,
      headers: { 'user-agent': UA, accept: 'text/html,text/plain;q=0.9,*/*;q=0.5', 'accept-encoding': 'gzip, deflate, br', 'accept-language': 'en-US,en;q=0.8' },
      timeout: 12_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let stream: NodeJS.ReadableStream = res;
      const enc = String(res.headers['content-encoding'] ?? '');
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      stream.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(); resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }); return; }
        chunks.push(c);
      });
      stream.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new WebSearchError('The page took too long to load')));
    req.on('error', reject);
  });
}

/** Opens a public web page and returns its readable text. Never reaches this server's own network. */
export async function readPage(rawUrl: string): Promise<Page> {
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new WebSearchError('Not a valid link'); }
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebSearchError('Only http and https links can be opened');
    if (url.username || url.password) throw new WebSearchError('Links with a login in them are not allowed');
    if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) throw new WebSearchError('That port is not allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && isPrivateAddress(host)) throw new WebSearchError('That address is not allowed');
    const res = await getOnce(url);
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = new URL(res.headers.location, url);
      continue;
    }
    if (res.status >= 400) throw new WebSearchError(`The page answered with an error (${res.status})`);
    const type = String(res.headers['content-type'] ?? '');
    const raw = res.body.toString('utf8');
    if (type.includes('html') || (!type && /<html|<body/i.test(raw))) {
      const { title, text } = htmlToText(raw);
      return { url: url.toString(), title, text: text.slice(0, MAX_PAGE_CHARS) };
    }
    if (type.startsWith('text/') || type.includes('json') || type.includes('xml')) {
      return { url: url.toString(), title: '', text: raw.slice(0, MAX_PAGE_CHARS) };
    }
    throw new WebSearchError(`Can't read this kind of file (${type.split(';')[0] || 'unknown'})`);
  }
  throw new WebSearchError('Too many redirects');
}

// ---- HTML to text ----

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head|template|iframe|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|li|ul|ol|tr|table|section|article|header|h[1-6]|blockquote|pre|dd|dt)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]*>/g, ' ');
  const text = decodeEntities(body)
    .split('\n').map((l) => l.replace(/[ \t\f\v\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
  return { title, text };
}
