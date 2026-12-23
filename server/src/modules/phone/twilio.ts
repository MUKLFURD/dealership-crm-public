import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../shared/errors.js';

/** The part of fetch this module uses, so tests can stand in for Twilio. */
export type PhoneFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<any>; arrayBuffer(): Promise<ArrayBuffer>; headers: { get(name: string): string | null } }>;

export interface TwilioAuth { accountSid: string; authToken: string }
type Params = Record<string, string | number | boolean | string[] | undefined>;

export class TwilioError extends HttpError {
  constructor(public code: number | null, public status: number, message: string) { super(502, message); }
}

/** Twilio's own wording is for developers; these are the ones people run into. */
const PLAIN: Record<number, string> = {
  20003: 'Twilio did not accept the Account SID and Auth Token',
  20404: 'Twilio no longer has this',
  21210: 'This number is not in the Twilio account',
  21211: 'This phone number is not valid',
  21214: 'This phone number cannot be called',
  21215: 'Calls to this country are turned off in Twilio',
  21216: 'Twilio does not allow calls to this number',
  21217: 'This phone number is not valid',
  21219: 'A Twilio trial account can only call numbers verified in Twilio',
  21408: 'Texts to this country are turned off in Twilio',
  21422: 'Someone else just took this number. Pick another one.',
  21606: 'This number cannot send texts',
  21608: 'A Twilio trial account can only text numbers verified in Twilio',
  21610: 'They texted STOP, so texts to them are blocked',
  21614: 'This is not a mobile number, so it cannot get texts',
  21617: 'The text is too long',
  21631: 'Buying this number needs an address in Twilio first',
  30003: 'Their phone is off or out of reach',
  30004: 'Their phone blocks texts from this number',
  30005: 'This phone number does not exist',
  30006: 'This is a landline, so it cannot get texts',
  30007: 'The phone company blocked it as spam',
  30034: 'The number is not registered for texting yet (A2P 10DLC in Twilio)',
};
export const plainError = (code: number | null, fallback = '') => (code && PLAIN[code]) || fallback || (code ? `Twilio error ${code}` : 'Twilio did not answer');

export class Twilio {
  constructor(private auth: TwilioAuth, private fetch: PhoneFetch) {}
  private get base() { return `https://api.twilio.com/2010-04-01/Accounts/${this.auth.accountSid}`; }
  private get headers() {
    return { authorization: `Basic ${Buffer.from(`${this.auth.accountSid}:${this.auth.authToken}`).toString('base64')}` };
  }

  /** path is below the account, such as "/Calls.json", or a whole address. */
  async request<T = any>(method: 'GET' | 'POST' | 'DELETE', path: string, params: Params = {}): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      for (const one of Array.isArray(v) ? v : [v]) q.append(k, String(one));
    }
    let url = path.startsWith('https://') ? path : this.base + path;
    const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers: { ...this.headers } };
    if (method === 'GET') { if (q.size) url += `?${q}`; } else if (method === 'POST') {
      init.headers['content-type'] = 'application/x-www-form-urlencoded';
      init.body = q.toString();
    }
    let res: Awaited<ReturnType<PhoneFetch>>;
    try { res = await this.fetch(url, init); } catch { throw new TwilioError(null, 0, 'Twilio could not be reached. Try again in a minute.'); }
    if (res.status === 204) return null as T;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const code = Number(data?.code) || (res.status === 401 ? 20003 : null);
      throw new TwilioError(code, res.status, plainError(code, data?.message ? `Twilio: ${data.message}` : ''));
    }
    return data as T;
  }

  /** A recording or a picture from a text. Only ever asks Twilio itself, because the login goes with it. */
  async download(url: string): Promise<{ data: Buffer; mime: string }> {
    if (!/^https:\/\/([a-z0-9-]+\.)*twilio\.com\//.test(url)) throw new TwilioError(null, 0, 'Not a Twilio address');
    const res = await this.fetch(url, { headers: this.headers });
    if (!res.ok) throw new TwilioError(null, res.status, `Twilio answered ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()), mime: (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim() };
  }
  recordingUrl(sid: string) { return `${this.base}/Recordings/${sid}.mp3`; }
}

/** Twilio signs every webhook: the full address followed by the sorted form fields, HMAC-SHA1 with the auth token. */
export function twilioSignature(authToken: string, url: string, params: Record<string, unknown>): string {
  const data = url + Object.keys(params).sort().map((k) => {
    const v = params[k];
    return Array.isArray(v) ? [...new Set(v.map(String))].sort().map((x) => k + x).join('') : k + String(v ?? '');
  }).join('');
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}
export function validSignature(authToken: string, url: string, params: Record<string, unknown>, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(twilioSignature(authToken, url, params)), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Lets one browser join its call, and come back to it after a network hiccup, for four hours (Twilio Access Token with a Voice grant). */
export function voiceToken(p: { accountSid: string; keySid: string; keySecret: string; appSid: string; identity: string; now?: number }): string {
  const now = Math.floor((p.now ?? Date.now()) / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' });
  const body = enc({
    jti: `${p.keySid}-${randomBytes(8).toString('hex')}`, iss: p.keySid, sub: p.accountSid, iat: now, exp: now + 4 * 3600,
    grants: { identity: p.identity, voice: { incoming: { allow: false }, outgoing: { application_sid: p.appSid } } },
  });
  return `${head}.${body}.${createHmac('sha256', p.keySecret).update(`${head}.${body}`).digest('base64url')}`;
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** <Tag a="b">inner</Tag>. inner is ready XML; use text() for words. */
export function tag(name: string, attrs: Record<string, string | number | boolean | undefined> = {}, inner = ''): string {
  const a = Object.entries(attrs).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('');
  return inner ? `<${name}${a}>${inner}</${name}>` : `<${name}${a}/>`;
}
export const text = esc;
export const twiml = (...parts: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Response>${parts.join('')}</Response>`;
