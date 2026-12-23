import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from '../../db.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { tag, text } from './twilio.js';

export type GreetingKind = 'welcome' | 'notice' | 'hold' | 'voicemail';
export const GREETING_KINDS: GreetingKind[] = ['welcome', 'notice', 'hold', 'voicemail'];
export type GreetingMode = 'file' | 'text' | 'music';
export interface Greeting { kind: GreetingKind; is_on: boolean; mode: GreetingMode; body: string; file_name: string | null; updated_at: Date | null; updated_by: string | null }
interface Row extends Greeting { stored_name: string | null }

const START: Record<GreetingKind, (dealer: string) => Pick<Greeting, 'is_on' | 'mode' | 'body'>> = {
  welcome: (d) => ({ is_on: true, mode: 'text', body: `Thanks for calling ${d}. Please stay on the line and we will be right with you.` }),
  notice: () => ({ is_on: true, mode: 'text', body: 'This call may be recorded.' }),
  hold: () => ({ is_on: true, mode: 'music', body: 'Thanks for holding. We will be right back with you.' }),
  voicemail: (d) => ({ is_on: true, mode: 'text', body: `You reached ${d}. We cannot take your call right now. Leave your name and the car you are asking about, and we will call you back.` }),
};

/** What callers hear, separate for every project: their own recording, a typed message, or (hold only) ready-made music. */
export class Greetings {
  constructor(private sql: Sql, private dealerName: (projectId: string) => Promise<string>, private uploadDir: string, private publicUrl: string, appSecret: string) {
    this.key = createHash('sha256').update(`phone-media:${appSecret}`).digest();
  }
  private key: Buffer;
  dir(projectId: string) { return join(this.uploadDir, 'phone', projectId); }

  private async rows(projectId: string): Promise<Map<GreetingKind, Row>> {
    const rows = await this.sql<Row[]>`select * from phone_greetings where project_id = ${projectId}`;
    return new Map(rows.map((r) => [r.kind, r]));
  }
  private async one(projectId: string, kind: GreetingKind): Promise<Row> {
    return (await this.rows(projectId)).get(kind)
      ?? { kind, ...START[kind](await this.dealerName(projectId)), file_name: null, stored_name: null, updated_at: null, updated_by: null };
  }

  async list(projectId: string): Promise<Greeting[]> {
    const all = await Promise.all(GREETING_KINDS.map((k) => this.one(projectId, k)));
    return all.map(({ kind, is_on, mode, body, file_name, updated_at, updated_by }) => ({ kind, is_on, mode, body, file_name, updated_at, updated_by }));
  }

  async save(projectId: string, kind: GreetingKind, userId: string, p: { is_on?: boolean; mode?: GreetingMode; body?: string }) {
    const g = { ...(await this.one(projectId, kind)), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as Row;
    if (g.mode === 'music' && kind !== 'hold') throw badRequest('Ready-made music is only for hold');
    if (g.is_on && g.mode === 'file' && !g.stored_name) throw badRequest('Upload the audio first');
    if (g.is_on && g.mode === 'text' && !g.body.trim()) throw badRequest('Type the message first');
    await this.write(projectId, userId, g);
  }

  /** The browser turns whatever was uploaded or recorded into a phone-quality WAV, which every provider can play. */
  async upload(projectId: string, kind: GreetingKind, userId: string, fileName: string, data: Buffer) {
    if (data.length < 100 || data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') throw badRequest('This is not audio we can play. Try an MP3 or WAV file.');
    const old = await this.one(projectId, kind);
    const stored = `greeting-${kind}-${randomUUID()}.wav`;
    await mkdir(this.dir(projectId), { recursive: true });
    await writeFile(join(this.dir(projectId), stored), data);
    await this.write(projectId, userId, { ...old, is_on: true, mode: 'file', file_name: fileName.slice(0, 200), stored_name: stored });
    if (old.stored_name) await rm(join(this.dir(projectId), old.stored_name), { force: true });
  }

  private async write(projectId: string, userId: string, g: Row) {
    await this.sql`insert into phone_greetings (project_id, kind, is_on, mode, body, file_name, stored_name, updated_by)
      values (${projectId}, ${g.kind}, ${g.is_on}, ${g.mode}, ${g.body.trim()}, ${g.file_name}, ${g.stored_name}, ${userId})
      on conflict (project_id, kind) do update set is_on = excluded.is_on, mode = excluded.mode, body = excluded.body, file_name = excluded.file_name,
        stored_name = excluded.stored_name, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async audio(projectId: string, kind: GreetingKind): Promise<Buffer> {
    const g = await this.one(projectId, kind);
    if (!g.stored_name) throw notFound('No audio uploaded yet');
    return this.read(projectId, g.stored_name);
  }
  private async read(projectId: string, stored: string) {
    try { return await readFile(join(this.dir(projectId), stored)); } catch { throw notFound('The audio is missing. Upload it again.'); }
  }

  /** The greeting as TwiML, '' when it is off. null: Twilio's own hold music. loop 0 repeats until the call moves on. */
  async say(projectId: string, kind: GreetingKind, loop = 1): Promise<string | null> {
    const g = await this.one(projectId, kind);
    if (!g.is_on) return '';
    if (g.mode === 'music') return null;
    if (g.mode === 'file' && g.stored_name) return tag('Play', { loop }, text(this.link('g', projectId, g.stored_name)));
    return g.body ? tag('Say', { voice: 'Polly.Joanna', loop }, text(g.body)) + (loop === 1 ? '' : tag('Pause', { length: 5 })) : '';
  }

  // ---- links Twilio can open without a login ----
  private sign(what: string) { return createHmac('sha256', this.key).update(what).digest('base64url'); }
  /** g: a greeting (project, stored name). f: a file in a text (id, time in ms until which it works). */
  link(type: 'g' | 'f', a: string, b: string | number): string {
    return `${this.publicUrl}/api/phone/media/${type}/${a}/${b}/${this.sign(`${type}/${a}/${b}`)}`;
  }
  checkLink(type: string, a: string, b: string, signature: string): boolean {
    const x = Buffer.from(this.sign(`${type}/${a}/${b}`)), y = Buffer.from(signature);
    return x.length === y.length && timingSafeEqual(x, y);
  }
  async linkedAudio(projectId: string, stored: string) { return this.read(projectId, stored); }
}

/** A US ringing tone, two seconds on and four off: what the caller hears while the team's screens ring. */
export function ringTone(): Buffer {
  const rate = 8000, samples = rate * 6;
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + samples * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < rate * 2; i++) {
    const t = i / rate;
    out.writeInt16LE(Math.round(4000 * (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 480 * t))), 44 + i * 2);
  }
  return out;
}
