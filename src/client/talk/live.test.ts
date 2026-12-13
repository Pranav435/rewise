import { describe, expect, it } from "vitest";
import type { LiveTalkResponse } from "@shared/api";
import type { TalkListenOptions, TalkListener, TalkTurnRequest } from "@shared/controller";
import type { Report } from "@shared/report";
import type { Conversation } from "@shared/talk";
import { createLiveConversation, pcmFromBase64, splitSentences, toBase64, type LiveSocket } from "./live";
import type { PcmPlayer } from "./pcm-player";

class FakeSocket implements LiveSocket {
  binaryType = "blob";
  sent: unknown[] = [];
  closed: { code?: number; reason?: string } | null = null;
  private handlers: Record<string, Array<(e: never) => void>> = {};
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  addEventListener(type: string, listener: (e: never) => void) {
    (this.handlers[type] ??= []).push(listener);
  }
  fire(type: string, event?: unknown) {
    for (const h of this.handlers[type] ?? []) h(event as never);
  }
  server(message: unknown) {
    this.fire("message", { data: JSON.stringify(message) });
  }
  ready() {
    this.fire("open");
    this.server({ setupComplete: {} });
  }
  texts() {
    return this.sent.flatMap((m) => {
      const t = (m as { realtimeInput?: { text?: string } }).realtimeInput?.text;
      return t === undefined ? [] : [t];
    });
  }
  audioSent() {
    return this.sent.filter((m) => (m as { realtimeInput?: { audio?: unknown } }).realtimeInput?.audio).length;
  }
}

function fakePlayer() {
  let drain: (() => void) | null = null;
  const p = {
    pushed: [] as Int16Array[],
    stops: 0,
    queuedMs: 0,
    playedMs: 0,
    playing: false,
    push(pcm: Int16Array) {
      p.pushed.push(pcm);
      p.queuedMs += (pcm.length / 24_000) * 1000;
      p.playing = true;
    },
    stop() {
      p.stops++;
      p.playing = false;
      p.queuedMs = 0;
      p.playedMs = 0;
    },
    progress: () => ({ queuedMs: p.queuedMs, playedMs: p.playedMs }),
    busy: () => p.playing,
    onDrain(l: () => void) {
      drain = l;
    },
    dispose() {},
    /** Everything queued has played. */
    finish() {
      p.playedMs = p.queuedMs;
      p.playing = false;
      drain?.();
    },
  };
  return p satisfies PcmPlayer & Record<string, unknown>;
}

const report = { sessionId: "s1", topics: [], doubts: [] } as unknown as Report;
const voice = (samples = 2400) => toBase64(new Uint8Array(samples * 2));

function setup(initial: Conversation | null = null) {
  let t = 1_000;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const sockets: FakeSocket[] = [];
  const grants: TalkTurnRequest[] = [];
  const saved: Conversation[] = [];
  let listenOptions: TalkListenOptions | null = null;
  let id = 0;
  let grantResult: () => Promise<LiveTalkResponse | null> = async () => ({ url: "wss://live.example/ws?access_token=t", model: "models/gemini-4-live", expiresAt: 0 });
  const player = fakePlayer();
  const c = createLiveConversation({
    sessionId: "s1",
    report,
    initial,
    talk: {
      save: async (conv) => void saved.push(conv),
      listen(options): TalkListener {
        listenOptions = options;
        return { ready: Promise.resolve(), setMuted: () => undefined, getLevel: () => 0, stop: async () => undefined };
      },
      live: async (request) => (grants.push({ ...request, turns: [...request.turns] }), grantResult()),
    },
    player,
    connect: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    now: () => t,
    after(fn, ms) {
      const timer = { at: t + ms, fn, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
    randomId: () => `id${++id}`,
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    c,
    player,
    sockets,
    grants,
    saved,
    get socket() {
      return sockets.at(-1)!;
    },
    get mic() {
      return listenOptions!;
    },
    setGrant(fn: () => Promise<LiveTalkResponse | null>) {
      grantResult = fn;
    },
    flush,
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        t = next.at;
        next.live = false;
        next.fn();
        await flush();
      }
      t = end;
    },
  };
}

async function opened(initial: Conversation | null = null) {
  const h = setup(initial);
  h.c.start(null);
  await h.flush();
  h.socket.ready();
  return h;
}

/** Rewise says `text` as one reply, all of it produced; it has not finished playing. */
function rewiseSays(h: ReturnType<typeof setup>, text: string) {
  h.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: voice() } }] }, outputTranscription: { text } } });
  h.socket.server({ serverContent: { generationComplete: true } });
  h.socket.server({ serverContent: { turnComplete: true } });
}

describe("live conversation", () => {
  it("opens: a token for the conversation so far, the setup, then Rewise speaks first", async () => {
    const h = setup();
    h.c.start(null);
    expect(h.c.getSnapshot().phase).toBe("starting");
    await h.flush();
    expect(h.grants).toEqual([{ sessionId: "s1", report, turns: [] }]);
    expect(h.socket.url).toBe("wss://live.example/ws?access_token=t");
    h.socket.fire("open");
    expect(h.socket.sent[0]).toEqual({ setup: { model: "models/gemini-4-live" } });
    h.socket.server({ setupComplete: {} });
    expect(h.socket.texts()).toEqual(["[begin]"]);
    expect(h.c.getSnapshot().phase).toBe("thinking");

    rewiseSays(h, " Shall we start with chlorophyll? Or a doubt?");
    let s = h.c.getSnapshot();
    expect(s.phase).toBe("speaking");
    expect(s.reply?.sentences).toEqual(["Shall we start with chlorophyll?", "Or a doubt?"]);
    expect(s.turns).toEqual([]);
    h.player.finish();
    s = h.c.getSnapshot();
    expect(s.phase).toBe("listening");
    expect(s.reply).toBeNull();
    expect(s.turns).toMatchObject([{ role: "tutor", text: "Shall we start with chlorophyll? Or a doubt?" }]);
    expect(s.turns[0]!.interrupted).toBeUndefined();
    expect(s.replayable).toEqual([s.turns[0]!.id]);
    await h.flush();
    expect(h.saved.at(-1)?.turns).toHaveLength(1);
  });

  it("a saved conversation carries on without Rewise opening again", async () => {
    const initial: Conversation = { sessionId: "s1", owner: "u", startedAt: 1, updatedAt: 2, turns: [{ id: "a", role: "tutor", text: "Hi.", at: 1 }] };
    const h = await opened(initial);
    expect(h.grants[0]!.turns).toHaveLength(1);
    expect(h.socket.texts()).toEqual([]);
    expect(h.c.getSnapshot().phase).toBe("listening");
  });

  it("the student talks; their words become their turn when Rewise answers, and late words join it", async () => {
    const h = await opened();
    rewiseSays(h, "Ready?");
    h.player.finish();
    h.socket.server({ serverContent: { inputTranscription: { text: "Chlorophyll green" } } });
    expect(h.c.getSnapshot()).toMatchObject({ phase: "hearing", live: "Chlorophyll green" });
    await h.advance(1000);
    expect(h.c.getSnapshot().phase).toBe("thinking");
    rewiseSays(h, "It reflects green light.");
    // The end of their sentence, transcribed just after the answer began.
    h.socket.server({ serverContent: { inputTranscription: { text: " kyun hai?" } } });
    h.player.finish();
    expect(h.c.getSnapshot().turns.map((t) => [t.role, t.text])).toEqual([
      ["tutor", "Ready?"],
      ["student", "Chlorophyll green kyun hai?"],
      ["tutor", "It reflects green light."],
    ]);
  });

  it("cut off by the student (the model's barge-in): the reply stays whole, marked with how much was heard", async () => {
    const h = await opened();
    h.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: voice() } }] } } });
    h.socket.server({ serverContent: { outputTranscription: { text: "First part. Second part." } } });
    h.player.playedMs = h.player.queuedMs / 2;
    h.socket.server({ serverContent: { inputTranscription: { text: "Wait" } } });
    h.socket.server({ serverContent: { interrupted: true } });
    const s = h.c.getSnapshot();
    expect(h.player.stops).toBe(1);
    expect(s.phase).toBe("hearing");
    expect(s.turns).toMatchObject([{ role: "tutor", text: "First part. Second part.", interrupted: true, said: 12 }]);
    expect(s.live).toBe("Wait");
  });

  it("talking over the end of a reply already produced stops it at once", async () => {
    const h = await opened();
    rewiseSays(h, "One. Two. Three.");
    await h.advance(2000);
    h.socket.server({ serverContent: { inputTranscription: { text: "Samajh gaya" } } });
    expect(h.player.stops).toBe(1);
    expect(h.c.getSnapshot().turns[0]).toMatchObject({ interrupted: true });
  });

  it("a typed turn cuts Rewise off, is sent as text, and the rest of the old reply is dropped", async () => {
    const h = await opened();
    h.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: voice() } }] }, outputTranscription: { text: "Long answer" } } });
    h.c.send("Explain stomata");
    expect(h.socket.texts()).toEqual(["[begin]", "Explain stomata"]);
    expect(h.c.getSnapshot().phase).toBe("thinking");
    // The rest of the old reply arrives before the model notices: dropped.
    h.socket.server({ serverContent: { outputTranscription: { text: " that keeps going" } } });
    h.socket.server({ serverContent: { interrupted: true } });
    rewiseSays(h, "Stomata are pores.");
    h.player.finish();
    expect(h.c.getSnapshot().turns.map((t) => [t.role, t.text, t.interrupted ?? false])).toEqual([
      ["tutor", "Long answer", true],
      ["student", "Explain stomata", false],
      ["tutor", "Stomata are pores.", false],
    ]);
  });

  it("microphone audio is held until the session is open, then sent", async () => {
    const h = setup();
    h.c.start(null);
    await h.flush();
    h.mic.onAudio!(new Int16Array(1600));
    h.mic.onAudio!(new Int16Array(1600));
    h.socket.fire("open");
    expect(h.socket.audioSent()).toBe(0);
    h.socket.server({ setupComplete: {} });
    expect(h.socket.audioSent()).toBe(1);
    h.mic.onAudio!(new Int16Array(800));
    expect(h.socket.audioSent()).toBe(1);
    h.mic.onAudio!(new Int16Array(800));
    expect(h.socket.audioSent()).toBe(2);
  });

  it("Google ending the connection: a new session with the conversation so far, once nobody is talking", async () => {
    const h = await opened();
    h.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: voice() } }] }, outputTranscription: { text: "Hello." } } });
    h.socket.server({ goAway: { timeLeft: "10s" } });
    expect(h.sockets).toHaveLength(1);
    h.socket.server({ serverContent: { turnComplete: true } });
    h.player.finish();
    await h.flush();
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[0]!.closed?.code).toBe(1000);
    expect(h.grants[1]!.turns.map((t) => t.text)).toEqual(["Hello."]);
    h.socket.ready();
    // Carrying on: Rewise does not open again.
    expect(h.socket.texts()).toEqual([]);
  });

  it("a dropped connection is tried again; the free limit is said plainly and not retried", async () => {
    const h = await opened();
    h.socket.fire("close", { code: 1006, reason: "" });
    await h.advance(1000);
    expect(h.sockets).toHaveLength(2);
    h.socket.ready();
    expect(h.c.getSnapshot().connectionLost).toBe(false);
    h.socket.fire("close", { code: 1011, reason: "RESOURCE_EXHAUSTED: quota" });
    await h.advance(5000);
    expect(h.sockets).toHaveLength(2);
    expect(h.c.getSnapshot().error).toMatch(/free limit/);
    h.c.retry();
    await h.flush();
    expect(h.sockets).toHaveLength(3);
  });

  it("listening pauses after a quiet stretch, closing the session; Resume opens a new one", async () => {
    const h = await opened();
    rewiseSays(h, "Ready?");
    h.player.finish();
    await h.advance(2 * 60_000 + 10);
    expect(h.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "idle" });
    expect(h.socket.closed?.code).toBe(1000);
    h.c.resume();
    await h.flush();
    expect(h.sockets).toHaveLength(2);
  });

  it("plays a reply again from its own audio", async () => {
    const h = await opened();
    rewiseSays(h, "Ready?");
    h.player.finish();
    const id = h.c.getSnapshot().turns[0]!.id;
    const before = h.player.pushed.length;
    h.c.replay(id);
    expect(h.player.pushed.length).toBe(before + 1);
    expect(h.c.getSnapshot()).toMatchObject({ phase: "speaking", replaying: id, reply: null });
    h.player.finish();
    expect(h.c.getSnapshot()).toMatchObject({ phase: "listening", replaying: null });
  });

  it("closing keeps what was being said and closes the session", async () => {
    const h = await opened();
    h.socket.server({ serverContent: { outputTranscription: { text: "Half a reply" } } });
    await h.c.close();
    await h.flush();
    expect(h.c.getSnapshot().phase).toBe("closed");
    expect(h.saved.at(-1)?.turns).toMatchObject([{ role: "tutor", text: "Half a reply", interrupted: true }]);
    expect(h.socket.closed?.code).toBe(1000);
  });
});

describe("helpers", () => {
  it("splits sentences, Devanagari full stops included", () => {
    expect(splitSentences("Haan. Ye sahi hai। And then?")).toEqual(["Haan.", "Ye sahi hai।", "And then?"]);
  });
  it("round-trips PCM through base64", () => {
    const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
    const bytes = new Uint8Array(pcm.buffer);
    expect([...pcmFromBase64(toBase64(bytes))]).toEqual([...pcm]);
  });
});
