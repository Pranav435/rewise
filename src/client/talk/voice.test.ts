import { describe, expect, test } from "vitest";
import type { UtteranceLike, VoiceLike } from "../audio/recap-player";
import type { NeuralSpeaker, NeuralVoices, VoiceDownload } from "../audio/piper/client";
import { createTutorVoice, type TalkAudio } from "./voice";

function fakeAudio() {
  const listeners = new Map<string, Set<() => void>>();
  const a = {
    src: "",
    ended: false,
    plays: [] as string[],
    pauses: 0,
    refuse: false,
    play() {
      a.plays.push(a.src);
      a.ended = false;
      return a.refuse ? Promise.reject(new Error("not allowed")) : Promise.resolve();
    },
    pause() {
      a.pauses++;
    },
    addEventListener(type: string, l: () => void) {
      (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(l);
    },
    removeEventListener(type: string, l: () => void) {
      listeners.get(type)?.delete(l);
    },
    removeAttribute() {
      a.src = "";
    },
    load: () => undefined,
    /** The clip playing ends. */
    end() {
      a.ended = true;
      listeners.get("ended")?.forEach((l) => l());
    },
  };
  return a as typeof a & TalkAudio;
}

function fakeSynth(voices: VoiceLike[] = [{ lang: "en-IN", name: "Rishi" }, { lang: "hi-IN", name: "Lekha" }]) {
  const s = {
    spoken: [] as UtteranceLike[],
    cancels: 0,
    speak(u: UtteranceLike) {
      s.spoken.push(u);
    },
    cancel() {
      s.cancels++;
    },
    pause: () => undefined,
    resume: () => undefined,
    getVoices: () => voices,
  };
  const createUtterance = (text: string): UtteranceLike => ({ text, lang: "", voice: null, rate: 1, onstart: null, onend: null, onerror: null });
  return { synth: s, createUtterance };
}

function fakeNeural(langs: string[]) {
  const pending = new Map<string, { resolve: (s: NeuralSpeaker) => void; reject: (e: Error) => void; progress?: (p: VoiceDownload) => void }>();
  const made: string[] = [];
  const voices: NeuralVoices & { finish(lang: string): void; fail(lang: string): void; progress(lang: string, p: VoiceDownload): void; made: string[] } = {
    made,
    has: (lang) => langs.includes(lang),
    load(lang, onDownload) {
      return new Promise((resolve, reject) => pending.set(lang, { resolve, reject, ...(onDownload ? { progress: onDownload } : {}) }));
    },
    warm: () => undefined,
    finish(lang) {
      pending.get(lang)?.resolve({
        lang,
        speak: async (text) => {
          made.push(text);
          return new Blob([text]);
        },
      });
    },
    fail(lang) {
      pending.get(lang)?.reject(new Error("offline"));
    },
    progress(lang, p) {
      pending.get(lang)?.progress?.(p);
    },
  };
  return voices;
}

function setup(options: { neural?: ReturnType<typeof fakeNeural> | null; phone?: boolean } = {}) {
  const audio = fakeAudio();
  const phone = options.phone === false ? null : fakeSynth();
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const log: string[] = [];
  const voice = createTutorVoice({
    neural: options.neural ?? null,
    audio,
    phone,
    createUrl: (b) => `blob:${(b as Blob).size}:${Math.random()}`,
    revokeUrl: () => undefined,
    setTimeout(fn, ms) {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout(h) {
      (h as { live: boolean }).live = false;
    },
  });
  voice.bind({ onStart: (i) => log.push(`start ${i}`), onDrain: () => log.push("drain") });
  const runTimers = (maxMs = Infinity) => {
    for (const t of timers.splice(0)) if (t.live && t.ms <= maxMs) t.fn();
  };
  return { voice, audio, phone, log, runTimers };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const s = (text: string, speech = text) => ({ text, speech });

describe("the phone's voice", () => {
  test("says the sentences in order, one at a time, then drains", () => {
    const t = setup();
    t.voice.say(s("One."));
    t.voice.say(s("Two."));
    expect(t.phone!.synth.spoken.map((u) => u.text)).toEqual(["One."]);
    expect(t.log).toEqual(["start 0"]);
    t.phone!.synth.spoken[0]!.onend!();
    expect(t.phone!.synth.spoken.map((u) => u.text)).toEqual(["One.", "Two."]);
    t.phone!.synth.spoken[1]!.onend!();
    expect(t.log).toEqual(["start 0", "start 1", "drain"]);
    expect(t.voice.busy()).toBe(false);
  });

  test("reads the speech script with a voice for its language, else the shown text in Indian English", () => {
    const t = setup();
    t.voice.use("hi");
    t.voice.say(s("Chlorophyll light leta hai.", "क्लोरोफ़िल लाइट लेता है।"));
    expect(t.phone!.synth.spoken[0]).toMatchObject({ text: "क्लोरोफ़िल लाइट लेता है।", lang: "hi-IN" });
    t.voice.stop();
    t.voice.use("ta");
    t.voice.say(s("Romba nalla.", "ரொம்ப நல்ல."));
    expect(t.phone!.synth.spoken[1]).toMatchObject({ text: "Romba nalla.", lang: "en-IN" });
  });

  test("an utterance that never ends (iOS) does not stall the reply", () => {
    const t = setup();
    t.voice.say(s("One."));
    t.voice.say(s("Two."));
    t.runTimers();
    expect(t.phone!.synth.spoken.map((u) => u.text)).toEqual(["One.", "Two."]);
  });

  test("stop() cancels at once and forgets the queue; the next reply counts from 0", () => {
    const t = setup();
    t.voice.say(s("One."));
    t.voice.say(s("Two."));
    t.voice.stop();
    expect(t.phone!.synth.cancels).toBe(1);
    t.phone!.synth.spoken[0]!.onend!(); // a late end from before the stop
    expect(t.phone!.synth.spoken).toHaveLength(1);
    t.voice.say(s("Again."));
    expect(t.log.at(-1)).toBe("start 0");
  });
});

describe("the neural voice", () => {
  test("downloads while the phone's voice speaks, then takes over at the next reply", async () => {
    const neural = fakeNeural(["hi"]);
    const t = setup({ neural });
    t.voice.use("hi");
    neural.progress("hi", { loaded: 10, total: 100 });
    expect(t.voice.status()).toEqual({ kind: "phone", lang: "hi", download: { loaded: 10, total: 100 } });
    const before = t.voice.status();
    expect(t.voice.status()).toBe(before); // the same object until it changes
    t.voice.say(s("Pehla.", "पहला।"));
    expect(t.phone!.synth.spoken).toHaveLength(1);
    neural.finish("hi");
    await flush();
    expect(t.voice.status()).toEqual({ kind: "neural", lang: "hi" });
    // This reply stays with the phone's voice; the next uses the neural one.
    t.voice.say(s("Doosra.", "दूसरा।"));
    t.phone!.synth.spoken[0]!.onend!();
    expect(t.phone!.synth.spoken).toHaveLength(2);
    t.voice.stop();
    t.voice.say(s("Teesra.", "तीसरा।"));
    await flush();
    expect(neural.made).toEqual(["तीसरा।"]);
    expect(t.audio.plays).toHaveLength(1);
    expect(t.log.at(-1)).toBe("start 0");
    t.audio.end();
    expect(t.log.at(-1)).toBe("drain");
  });

  test("a sentence whose speech script is still in Latin letters goes to the phone's voice", async () => {
    const neural = fakeNeural(["hi"]);
    const t = setup({ neural });
    t.voice.use("hi");
    neural.finish("hi");
    await flush();
    t.voice.say(s("Chlorophyll light leta hai.", "Chlorophyll light leta hai."));
    expect(neural.made).toEqual([]);
    expect(t.phone!.synth.spoken).toHaveLength(1);
  });

  test("a clip the element refuses to play is said by the phone's voice instead", async () => {
    const neural = fakeNeural(["en"]);
    const t = setup({ neural });
    t.voice.use("en");
    neural.finish("en");
    await flush();
    t.audio.refuse = true;
    t.voice.say(s("Hello."));
    await flush();
    expect(t.phone!.synth.spoken.map((u) => u.text)).toEqual(["Hello."]);
  });

  test("a chime cut short by a sentence does not swallow that sentence's end", async () => {
    const neural = fakeNeural(["en"]);
    const t = setup({ neural });
    t.voice.use("en");
    neural.finish("en");
    await flush();
    t.voice.chime();
    t.voice.say(s("Answer."));
    await flush();
    t.audio.end();
    expect(t.log.at(-1)).toBe("drain");
  });

  test("a failed download leaves the phone's voice in charge", async () => {
    const neural = fakeNeural(["hi"]);
    const t = setup({ neural });
    t.voice.use("hi");
    neural.fail("hi");
    await flush();
    expect(t.voice.status()).toEqual({ kind: "phone", lang: "hi", download: null });
  });
});

test("with no voice at all, each sentence counts as said (it is on screen) and the reply drains", () => {
  const t = setup({ phone: false });
  expect(t.voice.status()).toEqual({ kind: "none" });
  t.voice.say(s("One."));
  t.voice.say(s("Two."));
  t.runTimers();
  t.runTimers();
  expect(t.log).toEqual(["start 0", "start 1", "drain"]);
});
