import { describe, expect, test } from "vitest";
import {
  createRecapPlayer,
  pickVoice,
  splitSentences,
  type SpeechSynthLike,
  type UtteranceLike,
  type VoiceLike,
} from "./recap-player";

function fakeSynth(voices: VoiceLike[] = []) {
  const spoken: UtteranceLike[] = [];
  const log: string[] = [];
  const synth: SpeechSynthLike = {
    speak: (u) => (spoken.push(u), log.push("speak")),
    cancel: () => {
      log.push("cancel");
      spoken.length = 0;
    },
    pause: () => void log.push("pause"),
    resume: () => void log.push("resume"),
    getVoices: () => voices,
  };
  const createUtterance = (text: string): UtteranceLike => ({
    text,
    lang: "",
    voice: null,
    rate: 1,
    onstart: null,
    onend: null,
    onerror: null,
  });
  return { synth, createUtterance, spoken, log };
}

const TEXT =
  "Chalo, recap. Tumne 3.5 minute bola! Kya samjhe?\n\nAgli baar chlorophyll yaad rakho.";

describe("splitSentences", () => {
  test("splits on terminators and paragraphs, keeping decimals whole", () => {
    expect(splitSentences(TEXT)).toEqual([
      "Chalo, recap.",
      "Tumne 3.5 minute bola!",
      "Kya samjhe?",
      "Agli baar chlorophyll yaad rakho.",
    ]);
  });
  test("breaks very long sentences into short utterances", () => {
    const long =
      Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ") + ".";
    const parts = splitSentences(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 220)).toBe(true);
  });
});

describe("pickVoice", () => {
  test("prefers en-IN, then hi-IN, then the default", () => {
    const us = { lang: "en-US" };
    const hi = { lang: "hi-IN" };
    const en = { lang: "en_IN" };
    expect(pickVoice([us, hi, en])).toBe(en);
    expect(pickVoice([us, hi])).toBe(hi);
    expect(pickVoice([us])).toBeNull();
  });
});

describe("recap player", () => {
  test("queues one utterance per sentence inside play() and uses the preferred voice", () => {
    const f = fakeSynth([{ lang: "en-US" }, { lang: "en-IN", name: "Rishi" }]);
    const p = createRecapPlayer(TEXT, f);
    p.play();
    expect(f.spoken.map((u) => u.text)).toEqual(p.sentences);
    expect(
      f.spoken.every(
        (u) => (u.voice as VoiceLike).name === "Rishi" && u.lang === "en-IN",
      ),
    ).toBe(true);
    expect(p.getSnapshot().state).toBe("playing");
  });

  test("tracks the sentence being spoken and returns to idle at the end", () => {
    const f = fakeSynth();
    const p = createRecapPlayer(TEXT, f);
    p.play();
    f.spoken[2]!.onstart?.();
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 2 });
    f.spoken[3]!.onstart?.();
    f.spoken[3]!.onend?.();
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("pause and resume use the synth, resume does not requeue", () => {
    const f = fakeSynth();
    const p = createRecapPlayer(TEXT, f);
    p.play();
    p.pause();
    expect(p.getSnapshot().state).toBe("paused");
    p.play();
    expect(p.getSnapshot().state).toBe("playing");
    expect(f.log.filter((l) => l === "speak")).toHaveLength(4);
    expect(f.log).toContain("pause");
    expect(f.log).toContain("resume");
  });

  test("stop cancels and ignores late events from the cancelled queue", () => {
    const f = fakeSynth();
    const p = createRecapPlayer(TEXT, f);
    p.play();
    const first = f.spoken[0]!;
    p.stop();
    expect(f.log.slice(-2)).toEqual(["cancel", "resume"]);
    first.onstart?.();
    first.onerror?.();
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("Pause then Stop resumes the synth after cancel, and play() also resumes after cancel", () => {
    const f = fakeSynth();
    const p = createRecapPlayer(TEXT, f);
    p.play();
    p.pause();
    f.log.length = 0;
    p.stop();
    expect(f.log).toEqual(["cancel", "resume"]);
    f.log.length = 0;
    p.play();
    expect(f.log.slice(0, 2)).toEqual(["cancel", "resume"]);
  });

  test("a live error cancels the rest of the queue and goes idle", () => {
    const f = fakeSynth();
    const p = createRecapPlayer(TEXT, f);
    p.play();
    f.log.length = 0;
    f.spoken[1]!.onerror?.();
    expect(f.log).toContain("cancel");
    expect(p.getSnapshot().state).toBe("idle");
  });

  test("falls back to lang en-IN with no voice and re-picks on voiceschanged", () => {
    const f = fakeSynth();
    let changed: (() => void) | null = null;
    const voices: VoiceLike[] = [];
    f.synth.getVoices = () => voices;
    f.synth.addEventListener = (_t, l) => void (changed = l);
    const p = createRecapPlayer(TEXT, f);
    p.play();
    expect(f.spoken[0]!.lang).toBe("en-IN");
    expect(f.spoken[0]!.voice).toBeNull();
    p.stop();
    voices.push({ lang: "hi-IN" });
    changed!();
    p.play();
    expect(f.spoken[0]!.lang).toBe("hi-IN");
  });

  test("splits on the Devanagari danda", () => {
    expect(splitSentences("Pehla vakya। Doosra vakya॥ Teesra.")).toHaveLength(
      3,
    );
  });
});
