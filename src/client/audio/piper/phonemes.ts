/** Pure helpers for Piper inference (the worker uses them; tests cover them). */

/** The parts of a Piper voice's .onnx.json that inference reads. */
export interface PiperConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  phoneme_id_map: Record<string, number[]>;
  num_speakers: number;
  /** Piper 1.5+: vowel pairs the model learned as one symbol (e.g. ["a", "ɪ"]). */
  vowel_clusters?: string[][];
}

const BOS = "^";
const EOS = "$";
const PAD = "_";

/**
 * Phonemes (espeak-ng's, one code point each) to the model's input ids, the way Piper does it: BOS, then each phoneme
 * followed by PAD, then EOS. A vowel pair the model learned as one cluster becomes that cluster's id. Phonemes the
 * model has no id for are skipped.
 */
export function phonemeIds(phonemes: readonly string[], config: Pick<PiperConfig, "phoneme_id_map" | "vowel_clusters">): number[] {
  const map = config.phoneme_id_map;
  const clusters = new Set((config.vowel_clusters ?? []).map((c) => c.join("")));
  const pad = map[PAD] ?? [];
  const ids = [...(map[BOS] ?? []), ...pad];
  for (let i = 0; i < phonemes.length; i++) {
    let p = phonemes[i]!;
    const pair = p + (phonemes[i + 1] ?? "");
    if (clusters.has(pair) && map[pair]) {
      p = pair;
      i++;
    }
    const id = map[p];
    if (!id) continue;
    ids.push(...id, ...pad);
  }
  ids.push(...(map[EOS] ?? []));
  return ids;
}

/**
 * A sentence as espeak-ng should read it: Indic and Urdu full stops become ".", which espeak-ng reads as the end of a
 * sentence (it ignores "।"), and runs of whitespace collapse.
 */
export function speakable(sentence: string): string {
  return sentence
    .replace(/[।॥۔]/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

/** 16-bit mono PCM WAV, with `pauseSeconds` of silence after the speech (the gap before the next sentence). */
export function encodeWav(pcm: Float32Array, sampleRate: number, pauseSeconds = 0): ArrayBuffer {
  const pause = Math.round(sampleRate * pauseSeconds);
  const samples = pcm.length + pause;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return view.buffer;
}
