/**
 * Streaming downsampler + framer: arbitrary input rate (the real AudioContext rate, often 44100 or 48000) -> 16 kHz
 * PCM16 mono in fixed frames. Pure and allocation-light so it can run in the AudioWorklet and be unit-tested in node.
 *
 * Anti-aliasing: each output sample is a windowed-sinc (Kaiser) low-pass of the input around its position, flat to
 * about 6 kHz, half power at 8 kHz (the output's Nyquist) and about 70 dB down from 10 kHz, so the fricatives' energy
 * above 8 kHz ("s", "sh", "f") does not fold back over the speech band. It replaced a box filter (the average of the
 * input samples in each output sample's span) on 2026-12-12: that is only 3.5 dB down at 8 kHz and 9.5 dB at 12 kHz, so
 * a hiss of aliases from 8 to 16 kHz lay over the consonants the recogniser has to tell apart.
 *
 * Output sample k comes out once input sample ceil((k + 1) * ratio) - 1 has arrived, exactly when the box filter
 * produced it, so frame counts and timing are unchanged; its centre sits HALF_WIDTH input samples (about half a
 * millisecond) earlier, a constant delay. Before the first sample the input is taken to hold the first sample's value.
 */
export interface ResamplerFrame {
  pcm: Int16Array;
  /** Root-mean-square of the raw input over this frame, 0..1. */
  rms: number;
}

/** Kaiser window shape: about 70 dB of stopband attenuation. */
const KAISER_BETA = 6.8;
/** Half the filter's length, counted in output samples (17 output samples long, about 52 taps at 48 kHz). */
const HALF_WIDTH_OUT = 8.7;
/** Kernel table resolution: entries per input sample. */
const TABLE_RES = 128;

/** Modified Bessel function of the first kind, order 0 (series; converges fast for the arguments used here). */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 50; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

export class Resampler {
  private readonly ratio: number;
  private readonly frame: Int16Array;
  /** Half the kernel's width, in input samples. */
  private readonly half: number;
  /** The kernel h(t) for t = 0, 1/TABLE_RES, ... half (symmetric), unnormalised. */
  private readonly table: Float32Array;
  /** The newest input samples, by absolute index modulo its length. */
  private readonly ring: Float32Array;
  private readonly mask: number;
  private filled = 0;
  private inputIndex = 0; // samples consumed so far
  private nextOutAt: number; // input count at which the current output sample is complete
  private edge: number | null = null; // the first input sample, standing in for the samples before it
  private sumSquares = 0;
  private squareCount = 0;

  constructor(inputRate: number, outputRate: number, frameMs: number) {
    this.ratio = inputRate / outputRate;
    this.nextOutAt = this.ratio;
    this.frame = new Int16Array(Math.round((outputRate * frameMs) / 1000));
    // Cutoff (cycles per input sample): the output's Nyquist when downsampling, the input's when not.
    const cutoff = 0.5 / Math.max(1, this.ratio);
    this.half = Math.max(2, Math.ceil(HALF_WIDTH_OUT * Math.max(1, this.ratio)));
    this.table = new Float32Array(this.half * TABLE_RES + 2);
    const i0Beta = besselI0(KAISER_BETA);
    for (let i = 0; i < this.table.length; i++) {
      const t = i / TABLE_RES;
      const x = Math.min(1, t / this.half);
      const arg = Math.PI * 2 * cutoff * t;
      const sinc = t === 0 ? 1 : Math.sin(arg) / arg;
      this.table[i] = sinc * (besselI0(KAISER_BETA * Math.sqrt(1 - x * x)) / i0Beta);
    }
    let size = 1;
    while (size < 2 * this.half + this.ratio + 4) size *= 2;
    this.ring = new Float32Array(size);
    this.mask = size - 1;
  }

  /** Feed one input chunk; returns completed frames (copies, safe to transfer). */
  push(input: Float32Array): ResamplerFrame[] {
    const out: ResamplerFrame[] = [];
    for (let i = 0; i < input.length; i++) {
      const s = input[i] ?? 0;
      this.edge ??= s;
      this.ring[this.inputIndex & this.mask] = s;
      this.sumSquares += s * s;
      this.squareCount++;
      this.inputIndex++;
      while (this.inputIndex >= this.nextOutAt - 1e-9) {
        this.frame[this.filled++] = toInt16(this.sample(this.nextOutAt - 1 - this.half));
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

  /** The low-passed input at (fractional) input position `centre`; every sample it needs has arrived. */
  private sample(centre: number): number {
    const from = Math.ceil(centre - this.half);
    const to = Math.floor(centre + this.half);
    let acc = 0;
    let weight = 0;
    for (let n = from; n <= to; n++) {
      const pos = Math.abs(centre - n) * TABLE_RES;
      const j = Math.floor(pos);
      const frac = pos - j;
      const h = this.table[j]! + (this.table[j + 1]! - this.table[j]!) * frac;
      acc += h * (n < 0 ? (this.edge ?? 0) : this.ring[n & this.mask]!);
      weight += h;
    }
    // Normalised, so a steady level passes unchanged whatever the fractional position.
    return weight === 0 ? 0 : acc / weight;
  }
}

function toInt16(v: number): number {
  const c = v < -1 ? -1 : v > 1 ? 1 : v;
  return c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
}
