import { describe, expect, test } from "vitest";
import sampleRecap from "../../../fixtures/resources/g01-recap.txt?raw";
import sampleRecapSpeech from "../../../fixtures/resources/g01-recap.speech.txt?raw";
import {
  createNeuralRecapPlayer,
  createRecapPlayer,
  pickVoice,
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
  let ended = false; // like a real element: true once a clip has played to the end, false again on play()
  const audio: AudioLike & { fire(type: string): void } = {
    src: "",
    preload: "",
    get ended() {
      return ended;
    },
    play: () => ((ended = false), log.push(`play ${audio.src}`), Promise.resolve()),
    pause: () => void log.push("pause"),
    load: () => void log.push("load"),
    removeAttribute: (name) => void log.push(`remove ${name}`),
    addEventListener: (t, l) => void (handlers.get(t) ?? handlers.set(t, new Set()).get(t)!).add(l),
    removeEventListener: (t, l) => void handlers.get(t)?.delete(l),
    fire: (t) => {
      if (t === "ended") ended = true;
      handlers.get(t)?.forEach((l) => l());
    },
  };
  const clipOf = new Map<string, Blob>();
  const options = {
    createAudio: () => audio,
    createUrl: (blob: Blob) => {
      const url = `blob:${clipOf.size + 1}`;
      clipOf.set(url, blob);
      return url;
    },
    revokeUrl: (u: string) => void log.push(`revoke ${u}`),
  };
  /** The text of the clip now loaded (fake clips are Blobs of their sentence; the unlock clip is a real WAV). */
  const playing = async () => {
    const blob = clipOf.get(audio.src);
    if (!blob) return "";
    return blob.type === "text/plain" ? blob.text() : "silence";
  };
  return { audio, options, log, handlers, playing };
}

/** A voice whose clips are text Blobs; `hold` keeps a sentence's clip waiting until released. */
function fakeVoice(hold: string[] = []) {
  const asked: string[] = [];
  const waiting = new Map<string, () => void>();
  const clips = new Map<string, Promise<Blob>>();
  const voice = {
    speak(text: string) {
      let c = clips.get(text);
      if (!c) {
        asked.push(text);
        const blob = new Blob([text], { type: "text/plain" });
        c = hold.includes(text) ? new Promise<Blob>((r) => waiting.set(text, () => r(blob))) : Promise.resolve(blob);
        clips.set(text, c);
      }
      return c;
    },
  };
  return { voice, asked, release: (text: string) => waiting.get(text)?.() };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("neural voice player", () => {
  const SHOWN = "Pehli baat. Doosri baat. Teesri baat. Chauthi baat.";
  const SCRIPT = ["पहली बात.", "दूसरी बात.", "तीसरी बात.", "चौथी बात."];

  test("asks for the first sentences at once and plays the script, one clip a sentence, highlighting each", async () => {
    const a = fakeAudio();
    const v = fakeVoice();
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, v.voice, a.options);
    expect(v.asked).toEqual(SCRIPT.slice(0, 3)); // made ahead, before Play
    await flush();
    p.play(); // the first clip is ready: it plays inside the tap
    expect(await a.playing()).toBe("पहली बात.");
    expect(a.log.at(-1)).toBe(`play ${a.audio.src}`);
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 0 });
    a.audio.fire("ended");
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 1 });
    expect(await a.playing()).toBe("दूसरी बात.");
    expect(v.asked).toEqual(SCRIPT); // keeps three ahead
    a.audio.fire("ended");
    a.audio.fire("ended");
    await flush();
    expect(await a.playing()).toBe("चौथी बात.");
    a.audio.fire("ended");
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("with the first clip not ready, the tap plays silence (unlocking iOS audio) and the clip follows", async () => {
    const a = fakeAudio();
    const v = fakeVoice(["पहली बात."]);
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, v.voice, a.options);
    p.play();
    expect(await a.playing()).toBe("silence");
    expect(a.log).toEqual([`play ${a.audio.src}`]);
    a.audio.fire("ended"); // the silence ending does not skip a sentence
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 0 });
    v.release("पहली बात.");
    await flush();
    expect(await a.playing()).toBe("पहली बात.");
  });

  test("an ended event queued before the clip swapped in does not skip the clip", async () => {
    const a = fakeAudio();
    const v = fakeVoice(["पहली बात."]);
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, v.voice, a.options);
    p.play(); // silence plays
    v.release("पहली बात.");
    await flush(); // the clip swaps in and plays
    for (const l of a.handlers.get("ended") ?? []) l(); // the silence's late event: the element has not ended
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 0 });
    expect(await a.playing()).toBe("पहली बात.");
  });

  test("a clip the element cannot play hands over (onFail), not a Play that fails every time", async () => {
    const a = fakeAudio();
    let failed = 0;
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, fakeVoice().voice, a.options, () => failed++);
    await flush();
    p.play();
    a.audio.fire("error");
    expect(failed).toBe(1);
    expect(p.getSnapshot().state).toBe("idle");
  });

  test("waits on a slow sentence without skipping it; pause and stop cancel a clip still coming", async () => {
    const a = fakeAudio();
    const v = fakeVoice(["दूसरी बात."]);
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, v.voice, a.options);
    await flush();
    p.play();
    a.audio.fire("ended");
    expect(p.getSnapshot()).toEqual({ state: "playing", index: 1 }); // highlighted while it is made
    p.pause();
    v.release("दूसरी बात.");
    await flush();
    expect(await a.playing()).toBe("पहली बात."); // paused: the late clip did not start
    p.play();
    await flush();
    expect(await a.playing()).toBe("दूसरी बात.");
    p.stop();
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("pause and resume keep the clip's place; a system pause shows as paused", async () => {
    const a = fakeAudio();
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, fakeVoice().voice, a.options);
    await flush();
    p.play();
    const src = a.audio.src;
    p.pause();
    expect(p.getSnapshot()).toEqual({ state: "paused", index: 0 });
    p.play();
    expect(a.audio.src).toBe(src); // resumed, not restarted
    a.audio.fire("pause");
    expect(p.getSnapshot().state).toBe("paused");
  });

  test("a sentence the voice cannot make stops the player and reports it", async () => {
    const a = fakeAudio();
    let failed = 0;
    const voice = { speak: (t: string) => (t === "दूसरी बात." ? Promise.reject(new Error("crashed")) : Promise.resolve(new Blob([t], { type: "text/plain" }))) };
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, voice, a.options, () => failed++);
    await flush();
    p.play();
    a.audio.fire("ended");
    await flush();
    expect(failed).toBe(1);
    expect(p.getSnapshot()).toEqual({ state: "idle", index: -1 });
  });

  test("a script that does not line up is ignored; the shown text is read", async () => {
    const v = fakeVoice();
    createNeuralRecapPlayer(SHOWN, ["एक."], v.voice, fakeAudio().options);
    expect(v.asked).toEqual(["Pehli baat.", "Doosri baat.", "Teesri baat."]);
  });

  test("dispose releases the element and URLs, and a later play works again", async () => {
    const a = fakeAudio();
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, fakeVoice().voice, a.options);
    await flush();
    p.play();
    p.dispose();
    expect(a.log).toContain("revoke blob:1");
    expect([...a.handlers.values()].every((h) => h.size === 0)).toBe(true);
    p.play();
    expect(p.getSnapshot().state).toBe("playing");
  });

  test("a refused play() goes back to idle", async () => {
    const a = fakeAudio();
    a.audio.play = () => Promise.reject(new Error("NotAllowedError"));
    const p = createNeuralRecapPlayer(SHOWN, SCRIPT, fakeVoice().voice, a.options);
    await flush();
    p.play();
    await flush();
    expect(p.getSnapshot().state).toBe("idle");
  });
});

test("the sample recap's speech script lines up with its text, sentence for sentence", () => {
  const shown = splitParagraphs(sampleRecap);
  const spoken = splitParagraphs(sampleRecapSpeech);
  expect(spoken.map((p) => p.length)).toEqual(shown.map((p) => p.length));
  expect(spoken.flat().join(" ")).toMatch(/[\u0900-\u097F]/);
  // The neural voice garbles Latin-script words, so the script is all Devanagari (digits allowed).
  expect(spoken.flat().join(" ")).not.toMatch(/\p{Script=Latin}/u);
});
