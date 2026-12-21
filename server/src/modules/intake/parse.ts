/**
 * Reads whatever a website form or lead provider sends, in any format, so no inquiry is turned away
 * because of how it was sent: JSON, form fields, ADF/XML (the car-industry lead format) or plain text.
 */

/** Postgres refuses the NUL character in text and JSON; one stray NUL must not cost a lead. */
export function stripNul<T>(v: T): T {
  if (typeof v === 'string') return v.replace(/\u0000/g, '') as T;
  if (Array.isArray(v)) return v.map(stripNul) as T;
  if (v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[stripNul(k)] = stripNul(x);
    return out as T;
  }
  return v;
}

const decodeXml = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&amp;/g, '&')
  .trim();

/** Inner text of the first <tag ...>...</tag> in xml, or ''. */
function tag(xml: string, name: string, attr?: RegExp): string {
  const re = new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi');
  for (const m of xml.matchAll(re)) {
    if (attr && !attr.test(m[1] ?? '')) continue;
    return m[2];
  }
  return '';
}
const text = (xml: string, name: string, attr?: RegExp) => decodeXml(tag(xml, name, attr).replace(/<(?!!\[CDATA\[)[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** True when the text holds an ADF lead (<adf>...</adf>), as sent by most car lead providers. */
export const looksLikeAdf = (s: string) => /<adf[\s>]/i.test(s) && /<prospect[\s>]/i.test(s);

/** Flat fields from an ADF lead: names, email, phone, zip, vehicle, comments and the provider's name. */
export function parseAdf(xml: string): Record<string, string> {
  const customer = tag(xml, 'customer');
  const contact = tag(customer, 'contact') || customer;
  const vehicle = tag(xml, 'vehicle');
  const provider = tag(xml, 'provider');
  const vendor = tag(xml, 'vendor');
  const out: Record<string, string> = {
    first_name: text(contact, 'name', /part\s*=\s*["']first["']/i),
    last_name: text(contact, 'name', /part\s*=\s*["']last["']/i),
    name: text(contact, 'name', /part\s*=\s*["']full["']/i) || (!/part\s*=/i.test(contact) ? text(contact, 'name') : ''),
    email: text(contact, 'email'),
    phone: text(contact, 'phone'),
    zip: text(contact, 'postalcode'),
    message: text(customer, 'comments'),
    vehicle: [text(vehicle, 'year'), text(vehicle, 'make'), text(vehicle, 'model'), text(vehicle, 'trim')].filter(Boolean).join(' '),
    vin: text(vehicle, 'vin'),
    stock: text(vehicle, 'stock'),
    source: text(provider, 'name') || text(vendor, 'vendorname') || text(provider, 'service'),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

/**
 * The body of an intake request as an object, whatever format it came in.
 * Unreadable bodies give {} (the raw text is kept by the caller).
 */
export function parseIntakeBody(raw: unknown, contentType = ''): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw)) return Array.isArray(raw) ? { items: raw } : raw as Record<string, unknown>;
  const s = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'string' ? raw : '';
  const body = s.trim();
  if (!body) return {};
  if (looksLikeAdf(body)) return { ...parseAdf(body), format: 'adf' };
  if (/^[[{]/.test(body)) {
    try {
      const j = JSON.parse(body);
      if (j && typeof j === 'object') return Array.isArray(j) ? { items: j } : j;
    } catch { /* not JSON after all; try the other formats */ }
  }
  if (/^<\?xml|^</.test(body)) return xmlFields(body);
  if (/form-urlencoded/i.test(contentType) || /^[^\s=&]+=[^\s]*(&[^\s=&]+=[^\s]*)*$/.test(body)) {
    const out: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(body)) if (!(k in out)) out[k] = v;
    return out;
  }
  return textFields(body);
}

/** Any other XML: every leaf element as a field (<email>..</email> -> email). */
function xmlFields(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of xml.matchAll(/<([a-z_][\w.-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/gi)) {
    const v = decodeXml(m[2]);
    if (v && !(m[1] in out)) out[m[1]] = v;
  }
  return out;
}

/** Plain text such as "Name: Ann Lee\nEmail: ann@x.com". */
function textFields(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z][\w ()/-]{0,40}?)\s*[:=]\s*(.+)$/);
    if (m && !(m[1] in out)) out[m[1]] = m[2].trim();
  }
  if (!Object.keys(out).length) out.message = body.slice(0, 5000);
  return out;
}

/** Wrapper words that say nothing about what a field holds (fields[email][value] is the email). */
const GENERIC = new Set(['value', 'rawvalue', 'values', 'fields', 'field', 'data', 'form', 'formdata', 'answers', 'answer',
  'lead', 'leads', 'customer', 'contact', 'prospect', 'payload', 'body', 'submission', 'entry', 'items', 'item', 'input', 'response']);
const norm = (k: string) => k.toLowerCase().replace(/[^a-z]/g, '');

/**
 * Every text value in the payload under a simple key, nested objects and arrays included.
 * The key is the last meaningful part of the path, and {label: "Email", value: "..."} pairs use the label.
 * Keys closer to the top win.
 */
export function flattenFields(raw: Record<string, unknown>): Record<string, string> {
  const found: { key: string; value: string; depth: number }[] = [];
  const walk = (v: unknown, path: string[], depth: number) => {
    if (depth > 8 || v == null) return;
    if (typeof v === 'object') {
      if (!Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        const label = ['label', 'name', 'title', 'key', 'field', 'question'].map((k) => o[k]).find((x) => typeof x === 'string' && x.trim());
        const value = ['value', 'answer', 'text', 'response'].map((k) => o[k]).find((x) => x != null && typeof x !== 'object');
        if (typeof label === 'string' && value != null && Object.keys(o).length <= 5) {
          found.push({ key: norm(label), value: String(value).trim(), depth });
          return;
        }
        for (const [k, x] of Object.entries(o)) walk(x, [...path, ...k.split(/[[\].]+/).filter(Boolean)], depth + 1);
      } else v.forEach((x) => walk(x, path, depth + 1));
      return;
    }
    const segs = path.map(norm).filter((p) => p && !GENERIC.has(p));
    const key = segs.at(-1) ?? norm(path.at(-1) ?? '');
    const value = String(v).trim();
    if (key && value) found.push({ key, value, depth });
  };
  walk(raw, [], 0);
  const out: Record<string, string> = {};
  for (const f of found.sort((a, b) => a.depth - b.depth)) if (!(f.key in out)) out[f.key] = f.value;
  return out;
}
