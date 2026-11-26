/**
 * Streaming downsampler + framer: arbitrary input rate (the real AudioContext rate, often 44100
 * or 48000) -> 16 kHz PCM16 mono in fixed frames. Pure and allocation-light so it can run in the
 * AudioWorklet and be unit-tested in node. A box filter (average of the input samples that fall in
 * each output sample's span) is enough for speech recognition.
 */
export interface ResamplerFrame {
  pcm: Int16Array;
  /** Root-mean-square of the raw input over this frame, 0..1. */
  rms: number;
}

export class Resampler {
  private readonly ratio: number;
  private readonly frame: Int16Array;
  private filled = 0;
  private inputIndex = 0; // samples consumed so far
  private nextOutAt: number; // input index at which the current output sample is complete
  private acc = 0;
  private count = 0;
  private sumSquares = 0;
  private squareCount = 0;

  constructor(inputRate: number, outputRate: number, frameMs: number) {
    this.ratio = inputRate / outputRate;
    this.nextOutAt = this.ratio;
    this.frame = new Int16Array(Math.round((outputRate * frameMs) / 1000));
  }

  /** Feed one input chunk; returns completed frames (copies, safe to transfer). */
  push(input: Float32Array): ResamplerFrame[] {
    const out: ResamplerFrame[] = [];
    for (let i = 0; i < input.length; i++) {
      const s = input[i] ?? 0;
      this.sumSquares += s * s;
      this.squareCount++;
      this.acc += s;
      this.count++;
      this.inputIndex++;
      if (this.inputIndex >= this.nextOutAt - 1e-9) {
        this.frame[this.filled++] = toInt16(this.acc / this.count);
        this.acc = 0;
        this.count = 0;
        this.nextOutAt += this.ratio;
        if (this.filled === this.frame.length) {
          out.push({ pcm: this.frame.slice(), rms: Math.sqrt(this.sumSquares / this.squareCount) });
          this.filled = 0;
          this.sumSquares = 0;
          this.squareCount = 0;
        }
      }
    }
    return out;
  }
}

function toInt16(v: number): number {
  const c = v < -1 ? -1 : v > 1 ? 1 : v;
  return c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
}
