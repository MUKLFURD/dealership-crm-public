/** Sounds the CRM makes itself, so nothing has to be downloaded: ringing and a new text. */
let shared: AudioContext | null = null;
const context = () => { shared ??= new AudioContext(); shared.resume().catch(() => {}); return shared; };

function beep(ctx: AudioContext, to: AudioNode, freq: number, at: number, length: number, volume: number) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(volume, at + 0.02); g.gain.setValueAtTime(volume, at + length - 0.05); g.gain.linearRampToValueAtTime(0, at + length);
  o.connect(g).connect(to); o.start(at); o.stop(at + length);
}

/** Repeats a sound until the returned function is called. */
function repeat(every: number, play: (ctx: AudioContext, out: GainNode) => void): () => void {
  const ctx = context(), out = ctx.createGain();
  out.connect(ctx.destination);
  play(ctx, out);
  const t = setInterval(() => play(ctx, out), every);
  return () => { clearInterval(t); out.disconnect(); };
}
/** Someone is calling us. */
export const ringIn = () => repeat(3000, (ctx, out) => { for (const i of [0, 0.25, 0.8, 1.05]) { beep(ctx, out, 659, ctx.currentTime + i, 0.2, 0.12); beep(ctx, out, 784, ctx.currentTime + i, 0.2, 0.1); } });
export function textSound() { const ctx = context(); beep(ctx, ctx.destination, 880, ctx.currentTime, 0.12, 0.08); beep(ctx, ctx.destination, 1175, ctx.currentTime + 0.13, 0.18, 0.08); }

/** Any audio the browser can read (MP3, WAV, M4A from a phone, a recording), as the mono 8 kHz WAV phone lines use. */
export async function toPhoneWav(file: Blob): Promise<Blob> {
  const RATE = 8000;
  let audio: AudioBuffer;
  try { audio = await context().decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error('This is not audio we can play. Try an MP3 or WAV file.'); }
  if (audio.duration > 600) throw new Error('That is longer than 10 minutes. Pick something shorter.');
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * RATE)), RATE), src = off.createBufferSource();
  src.buffer = audio; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const word = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  word(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); word(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); word(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new Blob([v.buffer], { type: 'audio/wav' });
}
