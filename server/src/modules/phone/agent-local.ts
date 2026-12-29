import { isIP } from 'node:net';
import { badRequest } from '../../shared/errors.js';
import { linearToUlaw, ulawToLinear } from './agent-line.js';
import type { VoiceConnect } from './agent-talk.js';

/** The model name of an AI that runs on the dealership's own computer (deploy/local-voice). It speaks the language of OpenAI's Realtime API. */
export const LOCAL = 'local';
/** The voices of Qwen3-TTS that speak English well. */
export const LOCAL_VOICES = ['aiden', 'ryan', 'serena', 'vivian'] as const;
const PORT = 8765;

const PRIVATE = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|::1$)/i;
/** Where to connect to, from what someone typed: "100.101.102.103", "my-pc.tail1234.ts.net:8765" or "wss://ai.example.com". */
export function localAddress(typed: string): string {
  const text = typed.trim(), bad = badRequest('Type the address the way the AI computer shows it, such as 100.101.102.103');
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(text) ? text.replace(/^http/i, 'ws') : `ws://${text}`); } catch { throw bad; }
  if (!['ws:', 'wss:'].includes(u.protocol) || !u.hostname || u.username || u.search) throw bad;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // what callers say would cross the internet for anyone to read
  if (u.protocol === 'ws:' && !(isIP(host) ? PRIVATE.test(host) : !host.includes('.') || /\.(ts\.net|local|lan|internal)$/i.test(host))) throw badRequest('This address is on the open internet, so it has to start with wss://');
  if (u.protocol === 'ws:' && !u.port) u.port = String(PORT);
  return `${u.protocol}//${u.host}`;
}

/** A low-pass filter for sound at 16000 samples a second. It keeps what a phone line carries. */
const TAPS = (() => {
  const n = 31, cut = 3600 / 16000, mid = (n - 1) / 2;
  const h = Array.from({ length: n }, (_, i) => (i === mid ? 2 * cut : Math.sin(2 * Math.PI * cut * (i - mid)) / (Math.PI * (i - mid))) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))));
  const sum = h.reduce((a, b) => a + b);
  return h.map((x) => x / sum);
})();
/** Between the phone's 8000 samples a second and the 16000 of the local AI. Remembers the end of each piece, so there are no clicks between them. */
export class Resampler {
  private past = new Float64Array(TAPS.length - 1);
  private odd = 0;
  private filter(x: Float64Array): Float64Array {
    const all = new Float64Array(this.past.length + x.length), out = new Float64Array(x.length);
    all.set(this.past); all.set(x, this.past.length);
    for (let i = 0; i < x.length; i++) { let s = 0; for (let k = 0; k < TAPS.length; k++) s += TAPS[k] * all[i + k]; out[i] = s; }
    this.past = all.slice(all.length - this.past.length);
    return out;
  }
  up(pcm8: Buffer): Buffer {
    const x = new Float64Array(pcm8.length & ~1);
    for (let i = 0; i < x.length; i += 2) x[i] = pcm8.readInt16LE(i) * 2;
    return write(this.filter(x));
  }
  down(pcm16: Buffer): Buffer {
    const x = new Float64Array(pcm16.length >> 1);
    for (let i = 0; i < x.length; i++) x[i] = pcm16.readInt16LE(i * 2);
    const from = this.odd;
    this.odd = (this.odd + x.length) % 2;
    return write(this.filter(x).filter((_, i) => i % 2 === from));
  }
}
function write(x: Float64Array): Buffer {
  const b = Buffer.alloc(x.length * 2);
  x.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 2));
  return b;
}

/** Makes a connection to the local AI look like one to OpenAI on the phone: the only difference is the kind of sound, which is 16-bit at 16000 samples a second. */
export const withPhoneSound = (connect: VoiceConnect): VoiceConnect => async (o, on) => {
  const caller = new Resampler();
  let agent = new Resampler(), item = '';
  const socket = await connect(o, {
    closed: on.closed,
    message(m) {
      if (m.type !== 'response.output_audio.delta') return on.message(m);
      if (m.item_id !== item) { item = m.item_id; agent = new Resampler(); }
      on.message({ ...m, delta: linearToUlaw(agent.down(Buffer.from(m.delta, 'base64'))).toString('base64') });
    },
  });
  return {
    close: () => socket.close(),
    send: (m) => socket.send(m.type === 'input_audio_buffer.append' ? { ...m, audio: caller.up(ulawToLinear(Buffer.from(m.audio as string, 'base64'))).toString('base64') } : m),
  };
};
