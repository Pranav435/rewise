import { describe, expect, test } from "vitest";
import { createPiperVoices } from "./client";
import type { FromWorker, ToWorker } from "./protocol";
import { PIPER_VOICES, configUrl, modelUrl, piperVoiceFor } from "./voices";

/** A fake worker that answers like piper.worker.ts: progress then loaded, and a WAV per sentence. */
function fakeWorker(opts: { failSpeak?: boolean } = {}) {
  const sent: ToWorker[] = [];
  let made = 0;
  let terminated = 0;
  const make = () => {
    made++;
    const w = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      onerror: null as ((e: ErrorEvent) => void) | null,
      postMessage(msg: ToWorker) {
        sent.push(msg);
        const reply = (data: FromWorker) => queueMicrotask(() => w.onmessage?.({ data } as MessageEvent<FromWorker>));
        if (msg.type === "load") {
          reply({ type: "progress", id: msg.id, loaded: msg.voice.bytes / 2, total: msg.voice.bytes });
          reply({ type: "loaded", id: msg.id });
        } else if (opts.failSpeak) {
          reply({ type: "error", id: msg.id, message: "phonemizer: no output" });
        } else {
          reply({ type: "audio", id: msg.id, wav: new TextEncoder().encode(msg.text).buffer });
        }
      },
      terminate: () => void terminated++,
    };
    return w;
  };
  return { make, sent, made: () => made, terminated: () => terminated };
}

describe("Piper voices", () => {
  test("every recap voice language but Russian and Japanese has a voice; URLs point at the pinned revision", () => {
    expect(Object.keys(PIPER_VOICES).sort()).toEqual(["bn", "de", "en", "es", "fr", "gu", "hi", "it", "kn", "ml", "mr", "nl", "pt", "ta", "te", "ur"]);
    const hi = piperVoiceFor("hi")!;
    expect(modelUrl(hi)).toBe(
      "https://huggingface.co/rhasspy/piper-voices/resolve/7d1912925c997866f80a3948d2122926c87a6058/hi/hi_IN/priyamvada/medium/hi_IN-priyamvada-medium.onnx",
    );
    expect(configUrl(hi)).toBe(`${modelUrl(hi)}.json`);
    expect(piperVoiceFor("ru")).toBeNull();
  });

  test("one load per voice however many ask; download progress reaches every listener", async () => {
    const w = fakeWorker();
    const voices = createPiperVoices(w.make);
    const a: number[] = [];
    const b: number[] = [];
    const [s1, s2] = await Promise.all([voices.load("hi", (p) => a.push(p.loaded / p.total)), voices.load("hi", (p) => b.push(p.loaded / p.total))]);
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    expect(w.sent.filter((m) => m.type === "load")).toHaveLength(1);
    expect(a).toEqual([0.5]);
    expect(b).toEqual([0.5]);
  });

  test("a sentence becomes a WAV clip, made once however often it is asked for", async () => {
    const w = fakeWorker();
    const speaker = await createPiperVoices(w.make).load("hi");
    const [c1, c2] = await Promise.all([speaker.speak("नमस्ते."), speaker.speak("नमस्ते.")]);
    expect(c1).toBe(c2);
    expect(c1.type).toBe("audio/wav");
    expect(await c1.text()).toBe("नमस्ते.");
    expect(w.sent.filter((m) => m.type === "speak")).toEqual([{ type: "speak", id: 2, voiceId: "hi_IN-priyamvada-medium", text: "नमस्ते." }]);
  });

  test("a failed sentence rejects and can be asked for again; a language without a voice rejects", async () => {
    const w = fakeWorker({ failSpeak: true });
    const voices = createPiperVoices(w.make);
    const speaker = await voices.load("hi");
    await expect(speaker.speak("एक.")).rejects.toThrow("phonemizer: no output");
    await expect(speaker.speak("एक.")).rejects.toThrow();
    expect(w.sent.filter((m) => m.type === "speak")).toHaveLength(2);
    await expect(voices.load("ru")).rejects.toThrow("no voice for ru");
    expect(voices.has("ru")).toBe(false);
    expect(voices.has("ta")).toBe(true);
  });

  test("unused, the worker stops; the next sentence starts a new one and reloads the voice first", async () => {
    const w = fakeWorker();
    const voices = createPiperVoices(w.make, 20);
    const speaker = await voices.load("hi");
    await new Promise((r) => setTimeout(r, 40));
    expect(w.terminated()).toBe(1);
    expect(await (await speaker.speak("दो.")).text()).toBe("दो.");
    expect(w.made()).toBe(2);
    expect(w.sent.map((m) => m.type)).toEqual(["load", "load", "speak"]);
  });

  test("the worker holds one voice: after another language loads, the first loads again before it speaks", async () => {
    const w = fakeWorker();
    const voices = createPiperVoices(w.make);
    const hindi = await voices.load("hi");
    await voices.load("en");
    expect(await (await hindi.speak("एक.")).text()).toBe("एक.");
    expect(w.sent.map((m) => (m.type === "load" ? `load ${m.voice.id}` : `speak ${m.voiceId}`))).toEqual([
      "load hi_IN-priyamvada-medium",
      "load en_GB-cori-medium",
      "load hi_IN-priyamvada-medium",
      "speak hi_IN-priyamvada-medium",
    ]);
  });

  test("a worker that goes silent with work waiting is taken for dead: the wait fails, the next load starts fresh", async () => {
    let made = 0;
    const silent = () => {
      made++;
      return { onmessage: null, onerror: null, postMessage: () => undefined, terminate: () => undefined };
    };
    const voices = createPiperVoices(silent, 60_000, 20);
    await expect(voices.load("hi")).rejects.toThrow("voice stopped responding");
    await expect(voices.load("hi")).rejects.toThrow("voice stopped responding");
    expect(made).toBe(2);
  });

  test("a crashed worker fails what was waiting; the next load starts a fresh worker", async () => {
    const w = fakeWorker();
    let crash: (() => void) | null = null;
    const voices = createPiperVoices(() => {
      const worker = w.make();
      const post = worker.postMessage.bind(worker);
      worker.postMessage = (msg: ToWorker) => {
        if (msg.type === "load" && w.made() === 1) {
          w.sent.push(msg);
          crash = () => worker.onerror?.(new Event("error") as ErrorEvent);
          return;
        }
        post(msg);
      };
      return worker;
    });
    const first = voices.load("hi");
    crash!();
    await expect(first).rejects.toThrow("voice worker crashed");
    await expect(voices.load("hi")).resolves.toBeDefined();
    expect(w.made()).toBe(2);
  });
});
