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

export interface LineListener { heard(ulaw: Buffer): void; closed(): void }

/** The sound of one call, both ways. What the AI says arrives faster than it is spoken, so it waits here for its turn. */
export class Line {
  private queue: { item: string; sound: Buffer }[] = [];
  /** How much of each sentence the caller has heard, in ms. */
  private played = new Map<string, number>();
  private current: string | null = null;
  private rest: Buffer = Buffer.alloc(0);
  private timer: NodeJS.Timeout;
  private started = Date.now();
  private frames = 0;
  private lastHeard = Date.now();
  private waiting: (() => void)[] = [];
  private open = true;

  constructor(private socket: Socket, private l: LineListener) {
    this.timer = setInterval(() => this.tick(), FRAME_MS);
  }
  get speaking() { return this.queue.length > 0; }

  play(item: string, ulaw: Buffer) {
    // whole pieces only: what is left over goes in front of the next part
    const last = this.queue.at(-1);
    if (last && last.item === item && last.sound.length < FRAME) { this.queue.pop(); ulaw = Buffer.concat([last.sound, ulaw]); }
    for (let i = 0; i < ulaw.length; i += FRAME) this.queue.push({ item, sound: ulaw.subarray(i, i + FRAME) });
  }
  /** The caller talks over it: what was not said yet is dropped. Returns which sentence was cut off, and after how many ms. */
  clear(): { item: string; ms: number } | null {
    const item = this.queue[0]?.item ?? null;
    if (!item) return null;
    this.queue = [];
    this.done();
    return { item, ms: Math.max(0, (this.played.get(item) ?? 0) - AHEAD_MS) };
  }
  /** Resolves when everything was said. */
  async said() { if (this.queue.length && this.open) await new Promise<void>((ok) => this.waiting.push(ok)); }
  private done() { for (const ok of this.waiting.splice(0)) ok(); }

  private tick() {
    const now = Date.now();
    if (now - this.lastHeard > QUIET_MS) this.l.heard(SILENT_ULAW);
    const due = Math.floor((now - this.started + AHEAD_MS) / FRAME_MS);
    // the computer was asleep or very busy: go on from here instead of rushing through what was missed
    if (due - this.frames > 25) this.frames = due - 1;
    for (; this.frames < due; this.frames++) {
      const next = this.queue.shift();
      let sound: Buffer = SILENT_ULAW;
      if (next) {
        sound = next.sound.length === FRAME ? next.sound : Buffer.concat([next.sound, SILENT_ULAW.subarray(next.sound.length)]);
        if (this.current !== next.item) { this.current = next.item; this.played.set(next.item, 0); }
        this.played.set(next.item, this.played.get(next.item)! + FRAME_MS);
        if (!this.queue.length) this.done();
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
    if (whole) this.l.heard(linearToUlaw(all.subarray(0, whole)));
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
