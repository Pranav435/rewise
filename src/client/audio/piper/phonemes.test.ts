import { describe, expect, test } from "vitest";
import { encodeWav, phonemeIds, speakable } from "./phonemes";

const MAP: Record<string, number[]> = { _: [0], "^": [1], $: [2], " ": [3], n: [26], ə: [59], a: [14], ɪ: [74], aɪ: [140], ".": [10] };

describe("phonemeIds", () => {
  test("BOS, each phoneme followed by PAD, EOS (as Piper does)", () => {
    expect(phonemeIds(["n", "ə", "."], { phoneme_id_map: MAP })).toEqual([1, 0, 26, 0, 59, 0, 10, 0, 2]);
  });

  test("a vowel pair the model learned as one cluster becomes that cluster's id", () => {
    const config = { phoneme_id_map: MAP, vowel_clusters: [["a", "ɪ"]] };
    expect(phonemeIds(["n", "a", "ɪ"], config)).toEqual([1, 0, 26, 0, 140, 0, 2]);
    // without the cluster in the config, the pair stays two phonemes
    expect(phonemeIds(["n", "a", "ɪ"], { phoneme_id_map: MAP })).toEqual([1, 0, 26, 0, 14, 0, 74, 0, 2]);
  });

  test("phonemes the model has no id for are skipped", () => {
    expect(phonemeIds(["n", "θ", "ə"], { phoneme_id_map: MAP })).toEqual([1, 0, 26, 0, 59, 0, 2]);
  });
});

describe("speakable", () => {
  test("Indic and Urdu full stops become a period espeak-ng ends a sentence on", () => {
    expect(speakable("यह है।  और   यह भी॥")).toBe("यह है. और यह भी.");
    expect(speakable("یہ ہے۔")).toBe("یہ ہے.");
  });
});

describe("encodeWav", () => {
  test("16-bit mono PCM with the pause appended as silence", () => {
    const wav = new DataView(encodeWav(Float32Array.from([0, 1, -1, 0.5]), 22_050, 0.001));
    const text = (at: number, n: number) => String.fromCharCode(...new Uint8Array(wav.buffer, at, n));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(wav.getUint16(22, true)).toBe(1); // mono
    expect(wav.getUint32(24, true)).toBe(22_050);
    const samples = 4 + Math.round(22_050 * 0.001);
    expect(wav.getUint32(40, true)).toBe(samples * 2);
    expect(wav.byteLength).toBe(44 + samples * 2);
    expect([0, 1, 2, 3].map((i) => wav.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16383]);
    expect(wav.getInt16(44 + 4 * 2, true)).toBe(0); // the pause
  });
});
