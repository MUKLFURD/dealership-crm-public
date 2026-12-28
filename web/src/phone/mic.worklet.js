/** Turns the microphone into phone sound: fewer samples a second, 16 bits each, in equal pieces. Runs beside the page, so a busy page does not cut words. */
class Mic extends AudioWorkletProcessor {
  constructor({ processorOptions: { rate, piece } }) {
    super();
    this.step = sampleRate / rate;
    this.out = new Int16Array(piece);
    this.n = 0; this.sum = 0; this.count = 0; this.at = 0;
  }
  process([[sound]]) {
    for (const x of sound ?? []) {
      this.sum += x; this.count++; this.at++;
      if (this.at < this.step) continue;
      this.at -= this.step;
      this.out[this.n++] = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767;
      this.sum = this.count = 0;
      if (this.n === this.out.length) { this.port.postMessage(this.out.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
