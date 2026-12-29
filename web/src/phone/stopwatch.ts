/** Listens to both sides of a talk and measures how long each answer took: from the caller's last word to the first sound of the AI. */
export function stopwatch(caller: MediaStream, heard: (ms: number) => void) {
  const ctx = new AudioContext();
  const ear = (stream: MediaStream) => { const a = ctx.createAnalyser(); a.fftSize = 512; ctx.createMediaStreamSource(stream).connect(a); return a; };
  const data = new Float32Array(512);
  const level = (a: AnalyserNode) => { a.getFloatTimeDomainData(data); let s = 0; for (const x of data) s += Math.abs(x); return s / data.length; };
  const mic = ear(caller);
  let ai: AnalyserNode | null = null, noise = 0.003, since = 0, callerEnd = 0, aiEnd = 0, spoke = false;
  const timer = setInterval(() => {
    const now = performance.now();
    if (ai && level(ai) > 0.002) {
      if (spoke && now - aiEnd > 500 && now - callerEnd < 10_000) { heard(now - callerEnd); spoke = false; }
      aiEnd = now;
    }
    const m = level(mic);
    noise = Math.min(0.03, m < noise ? m : noise * 1.01 + 0.000003);
    if (m <= Math.max(0.006, noise * 3)) since = 0;
    else { since ||= now; if (now - since > 80) { spoke = true; callerEnd = now; } }
  }, 20);
  return { answers(stream: MediaStream) { ai = ear(stream); }, stop() { clearInterval(timer); void ctx.close(); } };
}
