import { describe, expect, test } from "vitest";
import { MAX_SPOKEN_SENTENCE_CHARS, SentenceStream, chunkSentence, countWords } from "./sentences";

/** Feeds `text` in chunks of `size` characters; returns every sentence, in order. */
function stream(text: string, size: number): string[] {
  const s = new SentenceStream();
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
  return [...out, ...s.flush()];
}

describe("SentenceStream", () => {
  test("a sentence is released as soon as the next character shows it ended", () => {
    const s = new SentenceStream();
    expect(s.push("Chlorophyll absorbs light.")).toEqual([]);
    expect(s.push(" It is")).toEqual(["Chlorophyll absorbs light."]);
    expect(s.push(" green? Yes")).toEqual(["It is green?"]);
    expect(s.flush()).toEqual(["Yes"]);
  });

  test("the same sentences whatever the chunking", () => {
    const text = "Theek hai, suno. pH 7 is neutral, and 3.5 is acidic! Kya samjha? Haan। अब बताओ॥ Done";
    const expected = ["Theek hai, suno.", "pH 7 is neutral, and 3.5 is acidic!", "Kya samjha?", "Haan।", "अब बताओ॥", "Done"];
    for (const size of [1, 2, 3, 7, 40, 500]) expect(stream(text, size)).toEqual(expected);
  });

  test("a decimal or a closing quote does not end a sentence early", () => {
    expect(stream("It is 9.8 metres per second. Next", 3)).toEqual(["It is 9.8 metres per second.", "Next"]);
    expect(stream('He said "stop." Then left.', 4)).toEqual(['He said "stop."', "Then left."]);
  });

  test("line breaks end a sentence; empty pieces never come out", () => {
    expect(stream("First line\n\nSecond line\n", 5)).toEqual(["First line", "Second line"]);
    expect(stream("   ", 1)).toEqual([]);
  });

  test("an over-long sentence is spoken in pieces at its commas, even before it ends", () => {
    const clause = "and the plant makes glucose from carbon dioxide and water";
    const long = `${Array.from({ length: 8 }, () => clause).join(", ")}.`;
    const s = new SentenceStream();
    const early = s.push(long.slice(0, 400));
    expect(early.length).toBeGreaterThan(0);
    const all = [...early, ...s.push(long.slice(400)), ...s.flush()];
    for (const piece of all) expect(piece.length).toBeLessThanOrEqual(MAX_SPOKEN_SENTENCE_CHARS);
    expect(all.join(" ").replace(/\s+/g, " ")).toBe(long);
  });
});

describe("chunkSentence", () => {
  test("short sentences are left alone", () => {
    expect(chunkSentence("Short one.")).toEqual(["Short one."]);
  });

  test("cuts at a clause break, else a space, never past the limit", () => {
    const pieces = chunkSentence("aaaa bbbb, cccc dddd, eeee", 12);
    expect(pieces).toEqual(["aaaa bbbb,", "cccc dddd,", "eeee"]);
    expect(chunkSentence("x".repeat(30), 10)).toEqual(["xxxxxxxxxx", "xxxxxxxxxx", "xxxxxxxxxx"]);
  });
});

test("countWords", () => {
  expect(countWords("  one two\nthree ")).toBe(3);
  expect(countWords("")).toBe(0);
});
