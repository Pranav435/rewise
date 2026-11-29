import { describe, expect, test } from "vitest";
import sampleRecap from "../../../fixtures/resources/g01-recap.txt?raw";
import sampleRecapSpeech from "../../../fixtures/resources/g01-recap.speech.txt?raw";
import {
  createAudioRecapPlayer,
  createRecapPlayer,
  pickVoice,
  sentenceEnds,
  splitParagraphs,
  splitSentences,
  type AudioLike,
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
  test("prefers the language's Indian locale, then any locale of it, else null", () => {
    const us = { lang: "en-US" };
    const hi = { lang: "hi-IN" };
    const en = { lang: "en_IN" };
    expect(pickVoice([us, hi, en])).toBe(en);
    expect(pickVoice([us, hi])).toBe(us);
    expect(pickVoice([hi])).toBeNull();
    expect(pickVoice([us, hi, en], "hi")).toBe(hi);
    expect(pickVoice([us, en], "hi")).toBeNull();
  });

  test("within a locale, natural network voices beat robotic local ones", () => {
    const compact = { lang: "hi-IN", name: "Lekha (Compact)", localService: true };
    const plain = { lang: "hi-IN", name: "Lekha", localService: true };
    const google = { lang: "hi-IN", name: "Google हिन्दी", localService: false };
    expect(pickVoice([compact, plain], "hi")).toBe(plain);
    expect(pickVoice([compact, plain, google], "hi")).toBe(google);
    expect(pickVoice([{ lang: "hi-IN", name: "Lekha (Enhanced)" }, plain], "hi")?.name).toBe("Lekha (Enhanced)");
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

describe("speech script on the phone's voice", () => {
  const SHOWN = "Ye core idea hai. Well done.";
  const SCRIPT = { lang: "hi", sentences: ["ये core idea है.", "Well done."] };

  test("a Hindi voice reads the Devanagari script", () => {
    const f = fakeSynth([{ lang: "en-IN" }, { lang: "hi-IN", name: "Google हिन्दी", localService: false }]);
    createRecapPlayer(SHOWN, f, SCRIPT).play();
    expect(f.spoken.map((u) => u.text)).toEqual(SCRIPT.sentences);
    expect(f.spoken[0]!.lang).toBe("hi-IN");
  });

  test("a phone without a Hindi voice reads the shown text in English", () => {
    const f = fakeSynth([{ lang: "en-IN", name: "Rishi" }]);
    createRecapPlayer(SHOWN, f, SCRIPT).play();
    expect(f.spoken.map((u) => u.text)).toEqual(["Ye core idea hai.", "Well done."]);
    expect(f.spoken[0]!.lang).toBe("en-IN");
  });

  test("a script that does not line up with the shown sentences is ignored", () => {
    const f = fakeSynth([{ lang: "hi-IN" }]);
    createRecapPlayer(SHOWN, f, { lang: "hi", sentences: ["एक."] }).play();
    expect(f.spoken.map((u) => u.text)).toEqual(["Ye core idea hai.", "Well done."]);
  });
});

function fakeAudio() {
  const handlers = new Map<string, Set<() => void>>();
  const log: string[] = [];
  const audio: AudioLike & { fire(type: string): void; duration: number } = {
    src: "",
    preload: "",
    currentTime: 0,
    duration: Number.NaN,
    ended: false,
    play: () => (log.push("play"), Promise.resolve()),
    pause: () => void log.push("pause"),
    load: () => void log.push("load"),
    removeAttribute: (name) => void log.push(`remove ${name}`),
    addEventListener: (t, l) => void (handlers.get(t) ?? handlers.set(t, new Set()).get(t)!).add(l),
    removeEventListener: (t, l) => void handlers.get(t)?.delete(l),
    fire: (t) => handlers.get(t)?.forEach((l) => l()),
  };
  const urls: string[] = [];
  const options = {
    createAudio: () => audio,
    createUrl: () => (urls.push("blob:1"), "blob:1"),
    revokeUrl: (u: string) => void log.push(`revoke ${u}`),
  };
  return { audio, options, log, urls, handlers };
}

describe("server voice player", () => {
  const SHOWN = "Pehli baat. Doosri baat. Teesri baat.";
  const blob = new Blob([new Uint8Array([1])], { type: "audio/mpeg" });

  test("creating it touches nothing; the first play makes the element inside the tap", () => {
    const a = fakeAudio();
    const p = createAudioRecapPlayer(SHOWN, [], blob, a.options);
    expect(a.urls).toHaveLength(0);
    p.play();
    expect(a.audio.src).toBe("blob:1");
    expect(a.log).toEqual(["play"]);
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 0 });
  });

  test("highlights by playback position, pauses, resumes, ends", () => {
    const a = fakeAudio();
    const p = createAudioRecapPlayer(SHOWN, ["एक.", "दो.", "तीन."], blob, a.options);
    p.play();
    a.audio.duration = 30;
    a.audio.currentTime = 15;
    a.audio.fire("timeupdate");
    expect(p.getSnapshot().index).toBe(1);
    p.pause();
    expect(p.getSnapshot()).toEqual({ state: "paused", index: 1 });
    p.play();
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 1 });
    a.audio.fire("ended");
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("a pause from the system shows as paused; stop rewinds; dispose releases and a later play works again", () => {
    const a = fakeAudio();
    const p = createAudioRecapPlayer(SHOWN, [], blob, a.options);
    p.play();
    a.audio.fire("pause");
    expect(p.getSnapshot().state).toBe("paused");
    a.audio.currentTime = 12;
    p.stop();
    expect(a.audio.currentTime).toBe(0);
    expect(p.getSnapshot().state).toBe("idle");
    p.dispose();
    expect(a.log).toContain("revoke blob:1");
    expect([...a.handlers.values()].every((h) => h.size === 0)).toBe(true);
    p.play();
    expect(a.urls).toHaveLength(2);
  });

  test("a refused play() goes back to idle", async () => {
    const a = fakeAudio();
    a.audio.play = () => Promise.reject(new Error("NotAllowedError"));
    const p = createAudioRecapPlayer(SHOWN, [], blob, a.options);
    p.play();
    await Promise.resolve();
    await Promise.resolve();
    expect(p.getSnapshot().state).toBe("idle");
  });

  test("sentence ends grow with the length of each sentence", () => {
    const ends = sentenceEnds(["a".repeat(8), "a".repeat(28)]);
    expect(ends[0]).toBeCloseTo(20 / 60);
    expect(ends[1]).toBe(1);
  });
});

test("the sample recap's speech script lines up with its text, sentence for sentence", () => {
  const shown = splitParagraphs(sampleRecap);
  const spoken = splitParagraphs(sampleRecapSpeech);
  expect(spoken.map((p) => p.length)).toEqual(shown.map((p) => p.length));
  expect(spoken.flat().join(" ")).toMatch(/[\u0900-\u097F]/);
});
