import { readFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';

/** What the phone system answered when it refused something. */
export class PbxError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export type PbxEvent = { type: string } & Record<string, any>;
export interface PbxListener {
  /** It just started, or we just reconnected to it. */
  up(): void;
  event(e: PbxEvent): void;
  /** A SIP account signed in or was refused. */
  accounts(states: Map<string, string>): void;
}

/** The phone system next to the CRM (Asterisk, see deploy/phone) that carries calls on SIP accounts. */
export interface Pbx {
  readonly up: boolean;
  /** The folder both of us use for greetings and recordings. */
  readonly dir: string;
  /** Where browsers' calls go, and the password they need there. */
  readonly browserUrl: string;
  readonly browserPassword: string;
  start(l: PbxListener): void;
  stop(): void;
  request(method: string, path: string, query?: Record<string, string | number | undefined>, body?: unknown): Promise<any>;
}

const RETRY = 3000;

/** Talks to Asterisk: its REST interface for calls, and its manager port only to hear about SIP sign-ins. */
export class Asterisk implements Pbx {
  up = false;
  browserPassword = '';
  private secret = '';
  private ws: WebSocket | null = null;
  private manager: Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private poll: NodeJS.Timeout | null = null;
  private stopped = false;
  private l!: PbxListener;

  constructor(private host: string, readonly dir: string, private log: (msg: string, err: unknown) => void) {}
  get browserUrl() { return `ws://${this.host}:8088/ws`; }

  start(l: PbxListener) { this.l = l; void this.open(); }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.down();
  }
  private down() {
    this.up = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.ws?.close(); this.ws = null;
    this.manager?.destroy(); this.manager = null;
  }
  private again() {
    if (this.stopped) return;
    this.down();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.open(), RETRY);
  }

  private async open() {
    try {
      // it makes new passwords every time it starts
      const [api, browser] = (await readFile(join(this.dir, 'secret'), 'utf8')).trim().split('\n');
      this.secret = api; this.browserPassword = browser;
    } catch { this.again(); return; } // not started yet
    const ws = new WebSocket(`ws://${this.host}:8088/ari/events?app=crm&subscribeAll=true&api_key=crm:${this.secret}`);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.up = true;
      this.listenToAccounts();
      this.l.up();
    };
    ws.onmessage = (m) => { try { this.l.event(JSON.parse(String(m.data))); } catch (e) { this.log('phone system news could not be read', e); } };
    ws.onclose = () => { if (this.ws === ws) this.again(); };
    ws.onerror = () => { if (this.ws === ws) this.again(); };
  }

  async request(method: string, path: string, query: Record<string, string | number | undefined> = {}, body?: unknown): Promise<any> {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const r = await fetch(`http://${this.host}:8088/ari${path}${q.size ? `?${q}` : ''}`, {
      method, signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Basic ${Buffer.from(`crm:${this.secret}`).toString('base64')}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw new PbxError(r.status, data?.message ?? data?.error ?? `The phone system answered ${r.status}`);
    return data;
  }

  /** Its manager port says when a sign-in changes. We then ask for the whole list, and also every half minute. */
  private listenToAccounts() {
    const s = connect(5038, this.host);
    this.manager = s;
    let rest = '', states = new Map<string, string>();
    const send = (o: Record<string, string>) => s.write(`${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    const ask = () => { states = new Map(); send({ Action: 'PJSIPShowRegistrationsOutbound' }); };
    s.setEncoding('utf8');
    s.on('connect', () => { send({ Action: 'Login', Username: 'crm', Secret: this.secret }); ask(); this.poll = setInterval(ask, 30_000); });
    s.on('data', (d: string) => {
      const blocks = (rest + d).split('\r\n\r\n');
      rest = blocks.pop()!;
      for (const b of blocks) {
        const e = Object.fromEntries(b.split('\r\n').map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1).trim()]; }));
        if (e.Event === 'Registry') ask();
        else if (e.Event === 'OutboundRegistrationDetail') states.set(e.ObjectName, e.Status);
        else if (e.Event === 'OutboundRegistrationDetailComplete') this.l.accounts(states);
      }
    });
    s.on('error', () => {});
    s.on('close', () => { if (this.manager === s) this.again(); });
  }
}
