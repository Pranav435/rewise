import { describe, expect, it, vi } from "vitest";
import type { Gap } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { SpeechEvents } from "@shared/speech";
import { DeepgramProvider, type WebSocketLike } from "./deepgram";

class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(d: string | ArrayBufferLike | ArrayBufferView) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverClose() {
    this.readyState = 3;
    this.onclose?.({});
  }
  receive(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  get json() {
    return this.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s) as { type: string });
  }
  get frames() {
    return this.sent.filter((s) => typeof s !== "string");
  }
}

const results = (o: {
  transcript: string;
  final?: boolean;
  speechFinal?: boolean;
  start?: number;
  words?: Array<[string, number, number, string?]>;
}) => ({
  type: "Results",
  is_final: o.final ?? true,
  speech_final: o.speechFinal ?? false,
  start: o.start ?? 0,
  duration: 1,
  channel: {
    alternatives: [
      {
        transcript: o.transcript,
        words: (o.words ?? []).map(([w, s, e, l]) => ({ word: w.toLowerCase(), punctuated_word: w, start: s, end: e, language: l })),
      },
    ],
  },
});

function setup(overrides: { mint?: () => Promise<never> } = {}) {
  FakeSocket.all = [];
  const segments: Segment[] = [];
  const interims: string[] = [];
  const gaps: Gap[] = [];
  const errors: string[] = [];
  const states: string[] = [];
  const events: SpeechEvents = {
    onSegment: (s) => segments.push(s),
    onInterim: (t) => interims.push(t),
    onConnectionState: (s) => states.push(s),
    onGap: (g) => gaps.push(g),
    onError: (e) => errors.push(e.code),
  };
  let now = 0;
  const mint = vi.fn(
    overrides.mint ??
      (async () => ({ provider: "deepgram" as const, token: "jwt-abc", expiresAt: 1, url: "wss://api.deepgram.com/v1/listen?model=nova-3" })),
  );
  const timeouts: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const intervals: Array<() => void> = [];
  const provider = new DeepgramProvider({
    mintToken: mint as never,
    createSocket: (url, protocols) => new FakeSocket(url, protocols),
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timeouts.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval: () => undefined,
    now: () => now,
    backoffMs: () => 10,
  });
  const frame = () => new Int16Array(1600);
  return {
    provider, segments, interims, gaps, errors, states, mint, timeouts, intervals, frame,
    advance: (ms: number) => (now += ms),
    runTimeouts: async () => {
      for (const t of timeouts.splice(0)) if (!t.cleared) t.fn();
      await Promise.resolve();
      await Promise.resolve();
    },
    events,
  };
}

describe("DeepgramProvider", () => {
  it("opens with the bearer subprotocol, sends PCM frames, builds a segment on speech_final", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const ws = FakeSocket.all[0] as FakeSocket;
    expect(ws.protocols).toEqual(["bearer", "jwt-abc"]);
    ws.open();
    h.provider.pushAudio(h.frame(), 1000); // first frame at session time 1000 ms
    expect(ws.frames).toHaveLength(1);

    ws.receive(results({ transcript: "photosynthesis mein", final: false }));
    expect(h.interims.at(-1)).toBe("photosynthesis mein");
    ws.receive(results({ transcript: "Photosynthesis mein", words: [["Photosynthesis", 0.1, 0.6, "hi"], ["mein", 0.7, 0.9, "hi"]] }));
    expect(h.segments).toHaveLength(0); // not speech_final yet
    ws.receive(results({ transcript: "plant sunlight.", speechFinal: true, words: [["plant", 1.0, 1.2, "en"], ["sunlight.", 1.2, 1.7, "en"]] }));
    expect(h.segments).toEqual([
      {
        id: "s0",
        seq: 0,
        text: "Photosynthesis mein plant sunlight.",
        startMs: 1100,
        endMs: 2700,
        words: [
          { text: "Photosynthesis", startMs: 1100, endMs: 1600, lang: "hi" },
          { text: "mein", startMs: 1700, endMs: 1900, lang: "hi" },
          { text: "plant", startMs: 2000, endMs: 2200, lang: "en" },
          { text: "sunlight.", startMs: 2200, endMs: 2700, lang: "en" },
        ],
      },
    ]);
  });

  it("flushes on UtteranceEnd and keeps seq increasing", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events, firstSeq: 4 });
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.open();
    h.provider.pushAudio(h.frame(), 0);
    ws.receive(results({ transcript: "one", words: [["one", 0, 0.3]] }));
    ws.receive({ type: "UtteranceEnd", last_word_end: 0.3 });
    ws.receive(results({ transcript: "two", speechFinal: true, words: [["two", 0.5, 0.8]] }));
    expect(h.segments.map((s) => [s.id, s.seq, s.text])).toEqual([["s4", 4, "one"], ["s5", 5, "two"]]);
  });

  it("sends KeepAlive after 8 s without audio", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.open();
    h.advance(7000);
    h.intervals[0]?.();
    expect(ws.json).toEqual([]);
    h.advance(1500);
    h.intervals[0]?.();
    expect(ws.json).toEqual([{ type: "KeepAlive" }]);
  });

  it("buffers while disconnected, reconnects with a fresh token and flushes in order", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const first = FakeSocket.all[0] as FakeSocket;
    first.open();
    h.provider.pushAudio(h.frame(), 0);
    first.serverClose();
    expect(h.states.at(-1)).toBe("reconnecting");
    h.provider.pushAudio(h.frame(), 100);
    h.provider.pushAudio(h.frame(), 200);
    await h.runTimeouts();
    expect(h.mint).toHaveBeenCalledTimes(2);
    const second = FakeSocket.all[1] as FakeSocket;
    second.open();
    expect(second.frames).toHaveLength(2);
    expect(h.gaps).toEqual([]);
    // provider time restarts at 0 on the new connection: anchored to the first buffered frame
    second.receive(results({ transcript: "hi", speechFinal: true, words: [["hi", 0, 0.2]] }));
    expect(h.segments[0]?.startMs).toBe(100);
  });

  it("keeps only the newest RECONNECT_BUFFER_MS and reports the dropped stretch as a gap", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const ws = FakeSocket.all[0] as FakeSocket;
    // never opened: 40 s of frames
    for (let i = 0; i < 400; i++) h.provider.pushAudio(h.frame(), i * 100);
    await h.runTimeouts();
    ws.open();
    expect(ws.frames).toHaveLength(300);
    expect(h.gaps).toEqual([{ fromMs: 0, toMs: 10000 }]);
  });

  it("stop() sends CloseStream, waits for finals, never rejects", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.open();
    h.provider.pushAudio(h.frame(), 0);
    const stopped = h.provider.stop();
    expect(ws.json).toContainEqual({ type: "CloseStream" });
    ws.receive(results({ transcript: "late final", words: [["late", 0.1, 0.3], ["final", 0.3, 0.5]] }));
    ws.serverClose();
    await stopped;
    expect(h.segments.map((s) => s.text)).toEqual(["late final"]);
  });

  it("stop() resolves after the 5 s wait even if the server never closes", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    (FakeSocket.all[0] as FakeSocket).open();
    const stopped = h.provider.stop();
    const t = h.timeouts.find((x) => x.ms === 5000);
    expect(t).toBeDefined();
    t?.fn();
    await expect(stopped).resolves.toBeUndefined();
  });

  it("start() resolves when the first token cannot be minted, buffers, and keeps retrying", async () => {
    const h = setup({ mint: () => Promise.reject(new Error("503")) });
    await expect(h.provider.start({ sessionId: "x", events: h.events })).resolves.toBeUndefined();
    expect(h.errors).toEqual(["token_failed"]);
    expect(h.states.at(-1)).toBe("reconnecting");
    for (let i = 0; i < 400; i++) h.provider.pushAudio(h.frame(), i * 100);
    h.provider.pushAudio(h.frame(), 40000);
    await h.provider.stop();
    expect(h.gaps.length).toBeGreaterThan(0);
    expect(h.segments).toEqual([]);
  });

  it("reports token failure during reconnect and keeps retrying", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.open();
    h.mint.mockRejectedValueOnce(new Error("down"));
    ws.serverClose();
    await h.runTimeouts();
    await h.runTimeouts();
    expect(h.errors).toContain("token_failed");
    expect(FakeSocket.all.length).toBe(2);
  });

  it("stop() while reconnecting tries one reconnect and flushes the buffer before declaring a gap", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const first = FakeSocket.all[0] as FakeSocket;
    first.open();
    first.serverClose();
    h.provider.pushAudio(h.frame(), 0);
    h.provider.pushAudio(h.frame(), 100);
    const stopped = h.provider.stop();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const second = FakeSocket.all[1] as FakeSocket;
    expect(second).toBeDefined();
    second.open();
    await Promise.resolve();
    expect(second.frames).toHaveLength(2);
    expect(second.json).toContainEqual({ type: "CloseStream" });
    second.serverClose();
    await stopped;
    expect(h.gaps).toEqual([]);
  });

  it("stop() while reconnecting reports a gap when the reconnect fails", async () => {
    const h = setup();
    await h.provider.start({ sessionId: "x", events: h.events });
    const first = FakeSocket.all[0] as FakeSocket;
    first.open();
    h.mint.mockRejectedValue(new Error("down"));
    first.serverClose();
    h.provider.pushAudio(h.frame(), 500);
    await h.provider.stop();
    expect(h.gaps).toEqual([{ fromMs: 500, toMs: 600 }]);
  });
});
