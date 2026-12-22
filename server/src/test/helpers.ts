import { createDb, type Sql } from '../db.js';
import { migrate } from '../migrate.js';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import type { FolderMail, MailTransport, IncomingMail, OutgoingMail } from '../modules/email/transport.js';
import type { DraftRequest, LlmProvider } from '../modules/ai/providers.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://crm:crm@localhost:5432/crm_test';

export const config: Config = {
  databaseUrl: TEST_DB, appSecret: 'test-secret-test-secret-test-secret-123', publicUrl: 'http://localhost:3000',
  port: 0, uploadDir: '/tmp/crm-test-uploads', imapPollSeconds: 60,
};

export async function freshDb(): Promise<Sql> {
  const sql = createDb(TEST_DB);
  await sql.unsafe('drop schema public cascade; create schema public;');
  await migrate(sql, () => {});
  return sql;
}

export class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  copies: { mail: OutgoingMail; to: string; messageId: string }[] = [];
  inbox: IncomingMail[] = [];
  private n = 0;
  async send(_s: unknown, mail: OutgoingMail) {
    this.sent.push(mail);
    return { messageId: `<out-${++this.n}@crm.test>` };
  }
  async sendCopy(_s: unknown, mail: OutgoingMail, to: string, messageId: string) { this.copies.push({ mail, to, messageId }); }
  async verify() {}
  async verifyImap() {}
  async fetchNew(_s: unknown, uidValidity: string | null, sinceUid: number) {
    if (uidValidity !== '1') return { uidValidity: '1', latestUid: 0, messages: [] };
    const messages = this.inbox.filter((m) => m.uid > sinceUid);
    return { uidValidity: '1', latestUid: Math.max(sinceUid, ...messages.map((m) => m.uid)), messages };
  }
  folders: Record<'inbox' | 'sent', FolderMail[]> = { inbox: [], sent: [] };
  async copyFolder(_s: unknown, folder: 'inbox' | 'sent', since: Date, pick: (v: string, uids: number[]) => Promise<number[]>, each: (m: FolderMail) => Promise<void>) {
    const all = this.folders[folder].filter((m) => m.date >= since);
    for (const uid of await pick('1', all.map((m) => m.uid))) await each(all.find((m) => m.uid === uid)!);
  }
  async fetchFile(_s: unknown, folder: 'inbox' | 'sent', _v: string, uid: number, index: number) {
    const f = this.folders[folder].find((m) => m.uid === uid)?.files[index];
    return f ? { filename: f.name, content: Buffer.from('file content') } : null;
  }
}

export class FakeProvider implements LlmProvider {
  name = 'fake';
  model = 'fake-1';
  calls: DraftRequest[] = [];
  async draft(req: DraftRequest) {
    this.calls.push(req);
    const isReply = req.user.includes("Write a reply");
    return { subject: isReply ? 'Re: test' : 'About your inquiry', body: isReply ? 'Reply body' : 'First email body' };
  }
}

/** Stands in for Open-Meteo: answers geocoding and forecast calls, and records the URLs. */
export class FakeWeather {
  urls: string[] = [];
  code = 0;
  temp = 71.6;
  fetch = async (url: string) => {
    this.urls.push(url);
    if (url.includes('geocoding-api')) {
      const name = decodeURIComponent(new URL(url).searchParams.get('name') ?? '');
      const places = [
        { name: 'Springfield', admin1: 'Illinois', latitude: 39.8, longitude: -89.64 },
        { name: 'Springfield', admin1: 'Missouri', latitude: 37.21, longitude: -93.29 },
      ];
      return { ok: true, status: 200, json: async () => ({ results: name === 'Springfield' ? places : undefined }) };
    }
    return { ok: true, status: 200, json: async () => ({ current: { temperature_2m: this.temp, weather_code: this.code, is_day: 1 } }) };
  };
}

export async function setup() {
  const sql = await freshDb();
  const transport = new FakeTransport();
  const provider = new FakeProvider();
  const weather = new FakeWeather();
  const { app, services } = await buildApp({ sql, config, transport, providerFactory: () => provider, weatherFetch: weather.fetch });
  await app.ready();
  const admin = await services.core.createUser({ email: 'admin@test.com', name: 'Ada Admin', password: 'admin-password-1', role: 'admin', workspaceId: null });
  const login = async (email: string, password: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    if (r.statusCode !== 200) throw new Error(`login failed: ${r.body}`);
    const c = r.cookies.find((c) => c.name === 'crm_session')!;
    return { cookie: `crm_session=${c.value}` };
  };
  const adminAuth = await login('admin@test.com', 'admin-password-1');
  const call = async (auth: { cookie: string } | null, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: auth ? { cookie: auth.cookie } : {} });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const close = async () => { await services.ai.idle(); await app.close(); await sql.end(); };
  return { sql, app, services, transport, provider, weather, admin, adminAuth, login, call, close };
}

export const settle = async (s: Awaited<ReturnType<typeof setup>>) => {
  await s.services.events.idle();
  await s.services.ai.idle();
};
