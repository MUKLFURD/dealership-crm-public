import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

/** Phone sound: 8000 samples a second, in pieces of 20 ms. */
const FRAME_MS = 20, FRAME = 160, SILENT_ULAW = Buffer.alloc(FRAME, 0xff);
/** How far ahead of time sound is handed over, so a late timer is not heard. */
const AHEAD_MS = 60;
/** Nothing heard from the caller for this long: some providers send nothing while they are quiet. */
const QUIET_MS = 100;

const TO_LINEAR = new Int16Array(256).map((_, i) => {
  const u = ~i & 0xff, t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return u & 0x80 ? 0x84 - t : t - 0x84;
});
export function ulawToLinear(b: Buffer): Buffer {
  const out = Buffer.alloc(b.length * 2);
  for (let i = 0; i < b.length; i++) out.writeInt16LE(TO_LINEAR[b[i]], i * 2);
  return out;
}
export function linearToUlaw(b: Buffer): Buffer {
  const out = Buffer.alloc(b.length >> 1);
  for (let i = 0; i < out.length; i++) {
    let s = b.readInt16LE(i * 2);
    const sign = s < 0 ? 0x80 : 0;
    s = Math.min(Math.abs(s), 32635) + 0x84;
    const exp = 31 - Math.clz32(s) - 7;
    out[i] = ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

/** How loud a piece of sound is, on average. Speech on the phone is in the hundreds or thousands. */
export function loudness(ulaw: Buffer): number {
  let sum = 0;
  for (const b of ulaw) sum += Math.abs(TO_LINEAR[b]);
  return ulaw.length ? sum / ulaw.length : 0;
}

/** Measures what the caller feels: from the end of their last word to the first sound of the answer. */
export class Stopwatch {
  readonly waits: number[] = [];
  /** The noise on the line while nobody talks. */
  private noise = 100;
  private run = 0;
  private spoke = false;
  private callerEnd = 0;
  private agentEnd = 0;

  caller(ulaw: Buffer, now: number) {
    const loud = loudness(ulaw);
    this.noise = Math.min(1000, loud < this.noise ? loud : this.noise * 1.01 + 0.1);
    this.run = loud > Math.max(200, this.noise * 3) ? this.run + ulaw.length / 8 : 0;
    // a click or a tap is shorter than a word
    if (this.run >= 80) { this.spoke = true; this.callerEnd = now; }
  }
  /** at: when the caller hears it. */
  agent(ulaw: Buffer, at: number) {
    if (loudness(ulaw) < AUDIBLE) return;
    // a pause between two sentences of the AI is not an answer
    if (this.spoke && at - this.agentEnd > 500) {
      const wait = Math.round(at - this.callerEnd);
      if (wait > 0 && wait < 10_000) this.waits.push(wait);
      this.spoke = false;
    }
    this.agentEnd = at;
  }
}
/** Quieter than this the AI is not saying anything. */
const AUDIBLE = 60;

/** What brings the sound: the phone system, or a browser that takes its place. */
export interface LineSocket { readonly writable: boolean; write(b: Buffer): unknown; destroy(): unknown }
export interface LineListener { heard(ulaw: Buffer): void; closed(): void }

/** The sound of one call, both ways. What the AI says arrives faster than it is spoken, so it waits here for its turn. */
export class Line {
  private queue: { item: string; sound: Buffer }[] = [];
  /** How much of each sentence the caller has heard, in ms. */
  private played = new Map<string, number>();
  private current: string | null = null;
  private rest: Buffer = Buffer.alloc(0);
  private tail: Buffer = Buffer.alloc(0);
  private timer: NodeJS.Timeout;
  private started = Date.now();
  private frames = 0;
  private lastHeard = Date.now();
  private waiting: (() => void)[] = [];
  private open = true;
  private audibleAt = 0;
  readonly watch = new Stopwatch();

  constructor(private socket: LineSocket, private l: LineListener) {
    this.timer = setInterval(() => this.tick(), FRAME_MS);
  }
  get speaking() { return this.queue.length > 0; }
  /** For how long the caller has heard nothing from the AI. */
  get quietMs() { return Date.now() - this.audibleAt; }

  play(item: string, ulaw: Buffer) {
    // whole pieces only: what is left over goes in front of the next part
    const last = this.queue.at(-1);
    if (last && last.item === item && last.sound.length < FRAME) { this.queue.pop(); ulaw = Buffer.concat([last.sound, ulaw]); }
    for (let i = 0; i < ulaw.length; i += FRAME) this.queue.push({ item, sound: ulaw.subarray(i, i + FRAME) });
    this.tick(); // the first word does not wait for the timer
  }
  /** Sound that arrives as fast as it is spoken, with the silence in between. It may not pile up here, or every answer would come later than the last. */
  stream(ulaw: Buffer) {
    const all = Buffer.concat([this.tail, ulaw]), frames: Buffer[] = [];
    for (let i = 0; i + FRAME <= all.length; i += FRAME) frames.push(all.subarray(i, i + FRAME));
    this.tail = all.subarray(frames.length * FRAME);
    if (!frames.length) return;
    const silent = frames.map((f) => loudness(f) < AUDIBLE), pausing = !this.queue.length && this.quietMs > 400;
    if (pausing) {
      if (!silent.includes(false)) return;
      // a little in hand, so the next piece may come late without a gap
      this.play('', Buffer.concat([SILENT_ULAW, SILENT_ULAW]));
    }
    let extra = this.queue.length + this.ahead(Date.now()) / FRAME_MS > 5 ? this.queue.length - 2 : 0;
    this.play('', Buffer.concat(frames.filter((_, i) => !silent[i] || extra-- <= 0)));
  }
  /** How much sound the phone system has in hand, in ms. */
  private ahead(now: number) { return Math.max(0, this.frames * FRAME_MS - (now - this.started)); }
  /** The caller talks over it: what was not said yet is dropped. Returns which sentence was cut off, and after how many ms. */
  clear(): { item: string; ms: number } | null {
    const item = this.queue[0]?.item ?? null;
    if (!item) return null;
    this.queue = [];
    this.done();
    return { item, ms: Math.max(0, (this.played.get(item) ?? 0) - this.ahead(Date.now())) };
  }
  /** Resolves when everything was said. */
  async said() { if (this.queue.length && this.open) await new Promise<void>((ok) => this.waiting.push(ok)); }
  private done() { for (const ok of this.waiting.splice(0)) ok(); }

  private tick() {
    const now = Date.now();
    if (now - this.lastHeard > QUIET_MS) this.l.heard(SILENT_ULAW);
    // silence is not handed over early, because the first word of an answer would have to wait behind it
    const due = Math.floor((now - this.started) / FRAME_MS);
    // the computer was asleep or very busy: go on from here instead of rushing through what was missed
    if (due - this.frames > 25) this.frames = due - 1;
    for (; this.frames < due + (this.queue.length ? AHEAD_MS / FRAME_MS : 0); this.frames++) {
      const next = this.queue.shift();
      let sound: Buffer = SILENT_ULAW;
      if (next) {
        sound = next.sound.length === FRAME ? next.sound : Buffer.concat([next.sound, SILENT_ULAW.subarray(next.sound.length)]);
        if (this.current !== next.item) { this.current = next.item; this.played.set(next.item, 0); }
        this.played.set(next.item, this.played.get(next.item)! + FRAME_MS);
        if (!this.queue.length) this.done();
        const at = now + this.ahead(now);
        this.watch.agent(sound, at);
        if (loudness(sound) >= AUDIBLE) this.audibleAt = at;
      }
      this.write(0x10, ulawToLinear(sound));
    }
  }
  private write(kind: number, data: Buffer) {
    if (!this.socket.writable) return;
    const head = Buffer.alloc(3);
    head[0] = kind; head.writeUInt16BE(data.length, 1);
    this.socket.write(Buffer.concat([head, data]));
  }
  /** One message from the phone system. */
  receive(kind: number, data: Buffer) {
    if (kind === 0x00) return this.close();
    if (kind !== 0x10) return;
    this.lastHeard = Date.now();
    const all = Buffer.concat([this.rest, data]), whole = all.length - (all.length % 2);
    this.rest = all.subarray(whole);
    if (!whole) return;
    const ulaw = linearToUlaw(all.subarray(0, whole));
    this.watch.caller(ulaw, this.lastHeard);
    this.l.heard(ulaw);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.timer);
    this.queue = [];
    this.done();
    this.socket.destroy();
    this.l.closed();
  }
}

/**
 * Where the phone system brings the sound of calls an AI agent takes (Asterisk's AudioSocket: a message is one byte for its kind,
 * two for its length, and the sound). Not open to the internet, and only a call that was announced here is let in.
 */
export class LineServer {
  private server: Server | null = null;
  private expected = new Map<string, (s: Socket) => (kind: number, data: Buffer) => void>();
  private sockets = new Set<Socket>();
  constructor(private port: number, private log: (msg: string, err: unknown) => void) {}

  async listen(): Promise<number> {
    if (!this.server) {
      const server = createServer((s) => this.accept(s));
      await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(this.port, '0.0.0.0', () => { server.off('error', fail); ok(); }); });
      server.on('error', (e) => this.log('the line for AI calls failed', e));
      this.server = server;
    }
    return (this.server.address() as AddressInfo).port;
  }
  /** The word the phone system has to say to be connected to this call. */
  expect(ready: (line: Line) => void, l: LineListener): string {
    const word = randomUUID();
    this.expected.set(word, (s) => {
      const line = new Line(s, l);
      s.on('close', () => line.close());
      ready(line);
      return (kind, data) => line.receive(kind, data);
    });
    setTimeout(() => this.expected.delete(word), 30_000).unref();
    return word;
  }
  private accept(s: Socket) {
    this.sockets.add(s);
    s.setNoDelay(true);
    s.on('error', () => s.destroy());
    s.on('close', () => this.sockets.delete(s));
    const late = setTimeout(() => s.destroy(), 5000);
    let rest: Buffer = Buffer.alloc(0), to: ((kind: number, data: Buffer) => void) | null = null;
    s.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d]);
      while (rest.length >= 3 && rest.length >= 3 + rest.readUInt16BE(1)) {
        const kind = rest[0], data = rest.subarray(3, 3 + rest.readUInt16BE(1));
        rest = rest.subarray(3 + data.length);
        if (to) { to(kind, data); continue; }
        const word = kind === 0x01 && data.length === 16 ? data.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : '';
        const start = this.expected.get(word);
        if (!start) { s.destroy(); return; }
        clearTimeout(late);
        this.expected.delete(word);
        to = start(s);
      }
    });
  }
  close() { for (const s of this.sockets) s.destroy(); this.server?.close(); this.server = null; }
}
