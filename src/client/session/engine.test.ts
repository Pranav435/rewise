import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api";
import { ApiRequestError } from "../api/errors";
import type { AnalyseRequest, ReportEvent, TutorRequest } from "@shared/api";
import { MAX_SESSION_MS, REPORT_DEADLINE_MS, TALK_TRANSCRIPT_WORDS } from "@shared/config";
import type { Conversation, TalkTurn } from "@shared/talk";
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { MicPermission } from "@shared/session";
import type { SpeechEvents, SpeechProvider } from "@shared/speech";
import { DEFAULT_SETTINGS, type SessionRecord } from "@shared/storage";
import { DEVICE_OWNER } from "@shared/memory";
import { attachedMaterial } from "@shared/controller";
import { MAX_MATERIALS, materialParts, type MaterialDigest } from "@shared/material";
import { createIdbRepository } from "../storage/idb";
import type { Capture, CaptureOptions, PreparedAudio } from "../capture/capture";
import { ANALYSIS_IDLE_MS, createSessionController, LEARN_AFTER_REPORT_MS, SPEECH_STOP_LIMIT_MS, type EngineDeps } from "./engine";
import { ENDED_NOT_SAVED_ANNOUNCEMENT } from "./reducer";

const kp = { id: "k", statement: "s", importance: "core", verdict: "solid", evidence: "e", correction: null, source: "general" } as const;
const makeReport = (sessionId: string, status: Report["status"] = "complete"): Report => ({
  sessionId, status, durationMs: 1000, gaps: [], doubts: [],
  topics: status === "complete" ? [{ id: "t1", title: "Photosynthesis", keyPoints: [kp], meter: 0.5, band: 1 }] : [],
});

class FakeSpeech implements SpeechProvider {
  kind: "deepgram" | "fake";
  events!: SpeechEvents;
  stopped = false;
  constructor(kind: "deepgram" | "fake") { this.kind = kind; }
  start = vi.fn(async (o: { events: SpeechEvents }) => { this.events = o.events; });
  pushAudio = vi.fn();
  stop = vi.fn(async () => { this.stopped = true; });
}

function setup(opts: { permission?: MicPermission; online?: boolean; speechMode?: "live" | "mock"; analyse?: ApiClient["analyse"]; upload?: ApiClient["uploadMaterial"]; link?: ApiClient["attachLinkMaterial"]; recapSpeech?: ApiClient["recapSpeech"]; learn?: ApiClient["learnMemory"]; tutor?: ApiClient["tutor"]; tokenFails?: boolean; configFails?: boolean; configHangs?: boolean; cached?: "mock" | "live"; repo?: ReturnType<typeof createIdbRepository>; account?: EngineDeps["account"]; startVisit?: () => boolean; analysisMode?: "live" | "mock" } = {}) {
  const repo = opts.repo ?? createIdbRepository(new IDBFactory(), "t" + Math.random());
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const stream = { getTracks: () => [] } as unknown as MediaStream;
  const prepared = { context: {}, moduleLoaded: Promise.resolve(), stream: null, dispose: vi.fn() } as unknown as PreparedAudio;
  let nowMs = 1_000_000;
  const tickers: Array<() => void> = [];
  const onlineListeners: Array<() => void> = [];
  const permissionListeners = new Set<(p: MicPermission) => void>();
  let online = opts.online ?? true;
  const captures: Array<{ options: CaptureOptions; start: ReturnType<typeof vi.fn>; rebase: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; ping: ReturnType<typeof vi.fn> }> = [];
  const speeches: FakeSpeech[] = [];
  const announce = vi.fn();
  const vibrate = vi.fn();
  const analyseCalls: unknown[] = [];
  const learnCalls: Array<Parameters<ApiClient["learnMemory"]>[0]> = [];
  let n = 0;
  const api: ApiClient = {
    getConfig: async () => { if (opts.configHangs) return new Promise<never>(() => undefined); if (opts.configFails) throw new Error("offline"); return { speech: opts.speechMode ?? "mock", analysis: opts.analysisMode ?? "mock", maxSessionMs: MAX_SESSION_MS }; },
    mintSpeechToken: async () => { throw new Error("no"); },
    uploadMaterial: opts.upload ?? (async (file) => ({ id: "m1", kind: "pdf", fileName: file.name, title: "T", topics: [], facts: [], pages: 1 })),
    attachLinkMaterial: opts.link ?? (async (url) => ({ id: "m2", kind: "link", fileName: "example.com", url, title: "Linked notes", topics: [], facts: [], pages: null })),
    streamResource: async function* () { yield "from-api"; },
    recapSpeech: opts.recapSpeech ?? (async (req) => ({ lang: "hi", paragraphs: req.paragraphs })),
    checkPractice: async () => ({ verdict: "correct", feedback: "Well done." }),
    talkLive: async () => null,
    tutor: opts.tutor ?? (async function* () {
      yield { type: "voice" as const, lang: "en" };
      yield { type: "sentence" as const, text: "Hi.", speech: "Hi." };
      yield { type: "done" as const };
    }),
    learnMemory: async (req) => { learnCalls.push(req); return opts.learn ? opts.learn(req) : { observations: [], outdated: [] }; },
    analyse:
      opts.analyse ??
      (async function* (req) {
        analyseCalls.push(req);
        yield { type: "outline", topics: [{ id: "t1", title: "Photosynthesis" }], doubts: [] } satisfies ReportEvent;
        const insufficient = req.segments.length === 0;
        yield { type: "done", report: makeReport(req.sessionId, insufficient ? "insufficient" : "complete") } satisfies ReportEvent;
      }),
  };
  const speechOptions: unknown[] = [];
  const deps: EngineDeps = {
    repo, memories: repo, talk: repo, api,
    ...(opts.account ? { account: opts.account } : {}),
    ...(opts.startVisit ? { startVisit: opts.startVisit } : {}),
    createCapture: (options) => {
      const start = vi.fn(async () => undefined);
      const rebase = vi.fn();
      const stop = vi.fn(async () => undefined);
      const ping = vi.fn(async () => undefined);
      captures.push({ options, start, rebase, stop, ping });
      return { start, stop, getLevel: () => 0.3, rebase, ping } satisfies Capture;
    },
    createSpeech: (kind, options) => {
      speechOptions.push(options);
      const s = new FakeSpeech(kind);
      if (kind === "deepgram" && opts.tokenFails) s.start.mockRejectedValueOnce(new Error("503"));
      speeches.push(s);
      return s;
    },
    clock: { now: () => nowMs, after: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; }, every: (fn) => { tickers.push(fn); return () => { tickers.splice(tickers.indexOf(fn), 1); }; } },
    announce, focusReportHeading: vi.fn(), vibrate,
    online: { isOnline: () => online, subscribe: (l) => { onlineListeners.push(l); return () => undefined; } },
    wakeLock: { acquire: vi.fn(async () => undefined), release: vi.fn(async () => undefined) },
    queryMicPermission: async () => opts.permission ?? "granted",
    watchMicPermission: (l) => {
      permissionListeners.add(l);
      return () => permissionListeners.delete(l);
    },
    requestMic: vi.fn(async () => stream),
    prepareAudio: vi.fn(() => prepared),
    randomId: () => `id-${++n}`,
    loadSampleReport: async () => makeReport("sample-test"),
    loadSampleResource: async (file) => (file === "g01-exam-answer.txt" ? "x".repeat(60) : file === "g01-recap.txt" ? "recap text" : null),
    configCache: { load: () => (opts.cached ? { speech: opts.cached, analysis: "mock", maxSessionMs: MAX_SESSION_MS } : null), save: vi.fn() },
    sleep: async () => undefined,
    log: vi.fn(),
  };
  const controller = createSessionController(deps);
  return {
    controller, repo, deps, timers, stream, prepared, speechOptions,
    fire: (ms?: number) => { for (const t of timers.filter((x) => !x.cancelled && (ms === undefined || x.ms === ms))) { t.cancelled = true; t.fn(); } }, captures, speeches, announce, vibrate, tickers, analyseCalls, learnCalls,
    setNow: (v: number) => (nowMs = v),
    permissionChanged: (p: MicPermission) => permissionListeners.forEach((l) => l(p)),
    permissionListeners,
    setOnline: (v: boolean) => { online = v; if (v) onlineListeners.forEach((l) => l()); },
    status: () => controller.getState().status,
    waitStatus: (s: string) => until(() => expect(controller.getState().status).toBe(s)),
  };
}

/** vi.waitFor polling every 5 ms, not 50: the engine settles in a few ticks, and 50 ms a wait added up to seconds. */
const until = <T,>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { interval: 5 });

const seg = (i: number, text: string): Segment => ({ id: `s${i}`, seq: i, text, startMs: i * 1000, endMs: i * 1000 + 900 });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("session engine", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it("granted start begins capture synchronously, persists segments, stops to a saved report; announces exactly twice; vibrates per doubt", async () => {
    await h.controller.ready;
    h.controller.start();
    expect(h.captures).toHaveLength(1); // created and started inside the same call stack
    expect(h.captures[0]?.start).toHaveBeenCalledTimes(1);
    expect(h.status()).toBe("listening");
    await until(() => expect(h.speeches).toHaveLength(1));
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const events = h.speeches[0]?.events as SpeechEvents;
    events.onSegment(seg(0, "Photosynthesis mein plant sunlight use karta hai"));
    events.onSegment(seg(1, "Doubt: stomata kya karte hain?"));
    events.onSegment(seg(2, "and the roots absorb water"));
    expect(h.vibrate).toHaveBeenCalledTimes(1);
    expect(h.announce).toHaveBeenCalledTimes(1);
    const id = h.controller.getState().sessionId as string;
    await until(async () => expect((await h.repo.getSegments(id)).map((s) => s.seq)).toEqual([0, 1, 2]));
    h.controller.stop();
    await h.waitStatus("report");
    expect(h.speeches[0]?.stopped).toBe(true);
    expect(h.captures).toHaveLength(1);
    expect(h.announce.mock.calls.map((c) => c[0])).toEqual(["Listening. Tap Stop when you're done.", "Stopped. Preparing your report."]);
    await until(async () => expect((await h.repo.getSession(id))?.status).toBe("analysed"));
    expect(await h.repo.getReport(id)).not.toBeNull();
  });

  it("Stop never waits forever on speech that never started: the report goes ahead, and a late start is closed", async () => {
    h = setup({ speechMode: "live" });
    // A Deepgram start stuck on a speech token that never comes (a stalled connection).
    let lateStart!: () => void;
    const hung = new FakeSpeech("deepgram");
    hung.start.mockImplementation(() => new Promise<void>((resolve) => (lateStart = resolve)));
    h.deps.createSpeech = () => hung;
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(hung.start).toHaveBeenCalled());
    h.controller.stop();
    await flush();
    expect(h.status()).toBe("stopping");
    h.fire(SPEECH_STOP_LIMIT_MS);
    await h.waitStatus("report");
    // The token finally arrives: nothing would ever close that stream, so it is closed at once.
    lateStart();
    await until(() => expect(hung.stop).toHaveBeenCalled());
  });

  it("prompt permission goes through priming, then starts listening", async () => {
    h = setup({ permission: "prompt" });
    await h.controller.ready;
    h.controller.start();
    expect(h.status()).toBe("priming");
    expect(h.captures).toHaveLength(0);
    h.controller.dispatch({ type: "PRIME_CONTINUE" });
    await h.waitStatus("listening");
    expect(h.captures).toHaveLength(1);
  });

  it("the sound check allowing the microphone: the next Start skips the microphone screen", async () => {
    h = setup({ permission: "prompt" });
    await h.controller.ready;
    h.controller.micAllowed();
    h.controller.start();
    expect(h.status()).toBe("listening");
    expect(h.captures).toHaveLength(1);
  });

  it("follows the browser's permission after load: allowed later skips the screen, taken away shows how to allow it", async () => {
    h = setup({ permission: "prompt" });
    await h.controller.ready;
    h.permissionChanged("granted");
    h.controller.start();
    expect(h.status()).toBe("listening");
    h.controller.dispose();

    h = setup({ permission: "granted" });
    await h.controller.ready;
    h.permissionChanged("denied");
    h.controller.start();
    expect(h.status()).toBe("priming");
    expect(h.controller.getState().permission).toBe("denied");
    expect(h.captures).toHaveLength(0);
    // An "unknown" from a confused browser changes nothing.
    h.permissionChanged("unknown");
    expect(h.controller.getState().permission).toBe("denied");
    h.controller.dispose();
    expect(h.permissionListeners.size).toBe(0);
  });

  it("denied mic in priming shows the denied state", async () => {
    h = setup({ permission: "prompt" });
    (h.deps.requestMic as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    await h.controller.ready;
    h.controller.start();
    h.controller.dispatch({ type: "PRIME_CONTINUE" });
    await until(() => expect(h.controller.getState().permission).toBe("denied"));
    expect(h.status()).toBe("priming");
  });

  it("network off at Stop fails, saves as pending with all segments; coming online analyses and saves the report", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const events = h.speeches[0]?.events as SpeechEvents;
    events.onSegment(seg(0, "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty"));
    const id = h.controller.getState().sessionId as string;
    h.setOnline(false);
    h.controller.stop();
    await h.waitStatus("failed");
    expect(h.controller.getState().error?.retryable).toBe(true);
    await until(async () => expect((await h.repo.getSession(id))?.status).toBe("pending-analysis"));
    expect(await h.repo.getSegments(id)).toHaveLength(1);
    h.setOnline(true);
    await h.waitStatus("report");
    await until(async () => expect(await h.repo.getReport(id)).not.toBeNull());
  });

  it("an analysis error event fails, and retry works", async () => {
    let attempt = 0;
    h = setup({
      analyse: async function* (req) {
        attempt++;
        if (attempt === 1) {
          yield { type: "error", error: { error: "analysis_failed", message: "boom", retryable: true } } satisfies ReportEvent;
          return;
        }
        yield { type: "done", report: makeReport(req.sessionId) } satisfies ReportEvent;
      },
    });
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    (h.speeches[0]?.events as SpeechEvents).onSegment(seg(0, "hello there"));
    h.controller.stop();
    await h.waitStatus("failed");
    h.controller.retryAnalysis();
    await h.waitStatus("report");
  });

  it("finds an orphan at startup and finishOrphan produces a report", async () => {
    const repo = createIdbRepository(new IDBFactory(), "orphans");
    const rec: SessionRecord = { id: "old", startedAt: 5, endedAt: null, durationMs: 0, level: "class-9", status: "recording", gaps: [], material: null, doubtCount: 0, title: null };
    await repo.createSession(rec);
    await repo.appendSegment("old", seg(0, "some saved words"));
    h = setup();
    // swap in the pre-populated repo
    const c = createSessionController({ ...h.deps, repo });
    await c.ready;
    expect(c.getOrphan()?.id).toBe("old");
    c.finishOrphan();
    await until(() => expect(c.getState().status).toBe("report"));
    expect(c.getOrphan()).toBeNull();
    expect((await repo.getReport("old"))?.sessionId).toBe("old");
  });

  it("discardOrphan removes it", async () => {
    const repo = createIdbRepository(new IDBFactory(), "orphans2");
    await repo.createSession({ id: "o", startedAt: 5, endedAt: null, durationMs: 0, level: "class-9", status: "recording", gaps: [], material: null, doubtCount: 0, title: null });
    const c = createSessionController({ ...setup().deps, repo });
    await c.ready;
    c.discardOrphan();
    await until(async () => expect(await repo.getSession("o")).toBeNull());
  });

  it("a near-empty session still ends on a report screen", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    h.setNow(1_000_000 + 3000);
    h.controller.stop();
    await h.waitStatus("report");
    expect(h.controller.getState().report?.status).toBe("insufficient");
  });

  it("a TICK reaching MAX_SESSION_MS auto-stops", async () => {
    await h.controller.ready;
    h.controller.start();
    expect(h.tickers).toHaveLength(1);
    h.setNow(1_000_000 + MAX_SESSION_MS);
    h.tickers[0]?.();
    await h.waitStatus("report");
    expect(h.announce).toHaveBeenCalledTimes(2);
  });

  it("config unreachable and no cache: Deepgram is used, never the fake", async () => {
    h = setup({ configFails: true });
    await h.controller.ready;
    expect(h.controller.getConfig()).toBeNull();
    h.controller.start();
    await until(() => expect(h.speeches.map((s) => s.kind)).toEqual(["deepgram"]));
    await flush();
    expect(h.controller.getState().segments).toEqual([]);
  });

  it("config unreachable but cached mock: uses the fake; explicit live uses Deepgram", async () => {
    h = setup({ configFails: true, cached: "mock" });
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches.map((s) => s.kind)).toEqual(["fake"]));
    const live = setup({ speechMode: "live" });
    await live.controller.ready;
    live.controller.start();
    await until(() => expect(live.speeches.map((s) => s.kind)).toEqual(["deepgram"]));
  });

  it("late finals during stopping are persisted once", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const speech = h.speeches[0] as FakeSpeech;
    speech.stop.mockImplementationOnce(async () => { speech.events.onSegment(seg(0, "last words here")); speech.events.onSegment(seg(0, "last words here")); });
    const id = h.controller.getState().sessionId as string;
    h.controller.stop();
    await h.waitStatus("report");
    expect(await h.repo.getSegments(id)).toHaveLength(1);
    expect(h.controller.getState().segments).toHaveLength(1);
  });

  it("interruption then resume records a gap and returns to listening", async () => {
    await h.controller.ready;
    h.controller.start();
    h.captures[0]?.options.onInterrupted("track-muted");
    expect(h.status()).toBe("interrupted");
    h.setNow(1_000_000 + 5000);
    h.controller.resume();
    expect(h.captures).toHaveLength(2);
    await h.waitStatus("listening");
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 0, toMs: 5000 }]);
    expect(h.captures[1]?.options.clockOffsetMs).toBe(5000);
  });

  describe("listening health (owner, 2026-12-12)", () => {
    /** Starts a live session with the recogniser connected; returns its speech events. */
    async function live() {
      const h = setup({ speechMode: "live" });
      await h.controller.ready;
      h.controller.start();
      await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
      const events = h.speeches[0]!.events;
      events.onConnectionState("open");
      return { h, events };
    }
    /** `seconds` of frames at `level` (0 = silence), one tick a second. */
    function listen(h: ReturnType<typeof setup>, fromS: number, seconds: number, level = 0) {
      for (let t = fromS; t < fromS + seconds; t++) {
        for (let f = 0; f < 10; f++) {
          h.setNow(1_000_000 + t * 1000 + f * 100);
          h.captures.at(-1)?.options.onFrame(new Int16Array(160).fill(level), t * 1000 + f * 100);
        }
        h.setNow(1_000_000 + (t + 1) * 1000);
        for (const tick of [...h.tickers]) tick();
      }
    }

    it("nothing heard in the first 15 s: pings, buzzes, lets go of the microphone and asks; Keep listening resumes", async () => {
      const { h } = await live();
      listen(h, 0, 14);
      expect(h.status()).toBe("listening");
      listen(h, 14, 2);
      expect(h.status()).toBe("interrupted");
      expect(h.controller.getState().noVoice).toBe("silent");
      expect(h.vibrate).toHaveBeenCalledWith([150, 100, 150]);
      expect(h.captures[0]!.ping).toHaveBeenCalledTimes(1);
      // Said only once the microphone is let go.
      await until(() => expect(h.announce).toHaveBeenLastCalledWith(expect.stringMatching(/^Rewise can't hear you\. Are you speaking\?/)));
      expect(h.captures[0]!.stop.mock.invocationCallOrder[0]!).toBeLessThan(h.announce.mock.invocationCallOrder.at(-1)!);
      // Nothing more reaches the recogniser while it asks.
      const pushed = h.speeches[0]!.pushAudio.mock.calls.length;
      h.captures[0]!.options.onFrame(new Int16Array(160), 16_000);
      expect(h.speeches[0]!.pushAudio.mock.calls.length).toBe(pushed);
      h.controller.resume();
      await h.waitStatus("listening");
      expect(h.controller.getState().noVoice).toBeNull();
      expect(h.captures).toHaveLength(2);
    });

    it("a voice with no words: asks as can't make out any words", async () => {
      const { h } = await live();
      listen(h, 0, 30, 2000);
      expect(h.controller.getState().noVoice).toBe("no-words");
    });

    it("15 s of nothing part-way through asks too; with too little for a report, 30 s on it ends and keeps nothing", async () => {
      const { h, events } = await live();
      const id = h.controller.getState().sessionId!;
      listen(h, 0, 3);
      events.onSegment(seg(3, "photosynthesis mein light"));
      listen(h, 3, 14);
      expect(h.status()).toBe("listening");
      listen(h, 17, 2);
      expect(h.status()).toBe("interrupted");
      await until(async () => expect(await h.repo.getSession(id)).not.toBeNull());
      h.fire(30_000);
      expect(h.status()).toBe("idle");
      expect(h.controller.getState().endedBy).toBe("inaudible");
      await until(() => expect(h.announce).toHaveBeenLastCalledWith(ENDED_NOT_SAVED_ANNOUNCEMENT));
      await until(async () => expect(await h.repo.getSession(id)).toBeNull());
      expect(await h.repo.getSegments(id)).toEqual([]);
    });

    it("with enough heard before it went quiet, ending by itself makes a report of that part", async () => {
      const { h, events } = await live();
      const id = h.controller.getState().sessionId!;
      events.onSegment(seg(1, "photosynthesis is how plants make food from light water and carbon dioxide in the leaves using chlorophyll and the sun every day"));
      listen(h, 1, 17);
      expect(h.status()).toBe("interrupted");
      h.setNow(1_000_000 + 60_000);
      h.fire(30_000);
      await h.waitStatus("report");
      expect(h.controller.getState()).toMatchObject({ endedBy: "inaudible" });
      // The session ends where listening paused, not when the 30 s ran out.
      expect(h.controller.getState().elapsedMs).toBeLessThan(20_000);
      await until(async () => expect((await h.repo.getSession(id))?.status).toBe("analysed"));
    });

    it("notes still being read when a session ends unheard and is not kept go back to home, attached for the next one", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const read = { id: "m1", kind: "pdf" as const, fileName: "notes.pdf", title: "T", topics: [], facts: [], pages: 1 };
      const h = setup({ speechMode: "live", upload: async () => { await gate; return read; } });
      await h.controller.ready;
      const p = h.controller.attachMaterial(new File(["x"], "notes.pdf", { type: "application/pdf" }));
      h.controller.start();
      await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
      h.speeches[0]!.events.onConnectionState("open");
      listen(h, 0, 16);
      expect(h.status()).toBe("interrupted");
      h.fire(30_000);
      expect(h.status()).toBe("idle");
      expect(h.controller.getMaterial().status).toBe("uploading");
      release();
      await p;
      expect(h.controller.getMaterial()).toEqual({ status: "ready", digest: read });
    });

    it("notes still being read go on to the new session after Start again", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const read = { id: "m1", kind: "pdf" as const, fileName: "notes.pdf", title: "T", topics: [], facts: [{ id: "f1", text: "A fact.", topicHint: "T" }], pages: 1 };
      const h = setup({ speechMode: "live", upload: async () => { await gate; return read; } });
      await h.controller.ready;
      const p = h.controller.attachMaterial(new File(["x"], "notes.pdf", { type: "application/pdf" }));
      h.controller.start();
      await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
      h.speeches[0]!.events.onConnectionState("open");
      listen(h, 0, 16);
      h.controller.restart();
      const second = h.controller.getState().sessionId!;
      release();
      await p;
      expect(h.controller.getMaterial()).toEqual({ status: "ready", digest: read });
      await until(async () => expect((await h.repo.getSession(second))?.material?.facts).toEqual(read.facts));
    });

    it("the microphone check holds the 30 s; Start again at the start deletes the empty session and starts a new one", async () => {
      const { h } = await live();
      const first = h.controller.getState().sessionId!;
      listen(h, 0, 16);
      expect(h.status()).toBe("interrupted");
      h.controller.noVoiceCheck(true);
      h.fire(30_000);
      expect(h.status()).toBe("interrupted");
      h.controller.noVoiceCheck(false);
      h.controller.restart();
      expect(h.status()).toBe("listening");
      expect(h.captures).toHaveLength(2);
      const second = h.controller.getState().sessionId!;
      expect(second).not.toBe(first);
      await until(async () => expect(await h.repo.getSession(first)).toBeNull());
      await until(async () => expect(await h.repo.getSession(second)).not.toBeNull());
      // The new session's own 15 s: the old timer is gone.
      h.fire(30_000);
      expect(h.status()).toBe("listening");
    });

    it("the demo recogniser (mock mode) never asks: its words do not come from the microphone", async () => {
      const h = setup({ speechMode: "mock" });
      await h.controller.ready;
      h.controller.start();
      await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
      h.speeches[0]!.events.onConnectionState("open");
      listen(h, 0, 30);
      expect(h.status()).toBe("listening");
    });

    it("no internet shows a notice at once, and it goes when the phone is back online; a dropped connection after a grace", async () => {
      const { h, events } = await live();
      events.onInterim("hello");
      listen(h, 0, 2, 2000);
      expect(h.controller.getState().notice).toBeNull();
      h.setOnline(false);
      listen(h, 2, 1, 2000);
      expect(h.controller.getState().notice).toBe("offline");
      h.setOnline(true);
      listen(h, 3, 1, 2000);
      expect(h.controller.getState().notice).toBeNull();
      events.onConnectionState("reconnecting");
      listen(h, 4, 2, 2000);
      expect(h.controller.getState().notice).toBeNull();
      listen(h, 6, 2, 2000);
      expect(h.controller.getState().notice).toBe("reconnecting");
      events.onConnectionState("open");
      listen(h, 8, 1, 2000);
      expect(h.controller.getState().notice).toBeNull();
      // Never announced while the microphone is open.
      expect(h.announce).toHaveBeenCalledTimes(1);
    });

    it("stopping clears the notice", async () => {
      const { h } = await live();
      h.setOnline(false);
      listen(h, 0, 1);
      expect(h.controller.getState().notice).toBe("offline");
      h.controller.stop();
      expect(h.controller.getState().notice).toBeNull();
    });
  });

  it("opens the sample report and streams the canned exam answer offline", async () => {
    await h.controller.ready;
    h.controller.openSampleReport();
    await h.waitStatus("report");
    const topic = h.controller.getState().report?.topics[0];
    const chunks: string[] = [];
    for await (const c of h.controller.streamResource({ kind: "exam-answer", topic, level: "class-10", transcript: "", material: null } as never)) chunks.push(c);
    expect(chunks.join("")).toBe("x".repeat(60));
    expect(chunks.length).toBeGreaterThan(1);
  });

  it("attaches material and re-analyses from the report", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    (h.speeches[0]?.events as SpeechEvents).onSegment(seg(0, "hello there friend"));
    h.controller.stop();
    await h.waitStatus("report");
    await h.controller.attachMaterial(new File(["x"], "notes.pdf", { type: "application/pdf" }));
    expect(h.controller.getMaterial().status).toBe("ready");
    await until(() => expect(h.analyseCalls).toHaveLength(2));
    expect((h.analyseCalls[1] as { material: unknown }).material).not.toBeNull();
    await flush();
  });

  it("silently analyses pending sessions at startup", async () => {
    const repo = createIdbRepository(new IDBFactory(), "pend");
    await repo.createSession({ id: "p", startedAt: 5, endedAt: 9, durationMs: 4000, level: "class-9", status: "pending-analysis", gaps: [], material: null, doubtCount: 0, title: null });
    await repo.appendSegment("p", seg(0, "words words"));
    const c = createSessionController({ ...setup().deps, repo });
    await c.ready;
    expect(await repo.getReport("p")).not.toBeNull();
    expect(c.getState().status).toBe("idle");
  });

  it("in-place recovery records the gap and rebases the capture clock past it", async () => {
    await h.controller.ready;
    h.controller.start();
    h.captures[0]?.options.onInterrupted("audio-context-interrupted");
    h.setNow(1_000_000 + 6000);
    h.captures[0]?.options.onRecovered();
    expect(h.status()).toBe("listening");
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 0, toMs: 6000 }]);
    expect(h.captures[0]?.rebase).toHaveBeenCalledWith(6000);
  });

  it("settings.save awaits the write and mirrors the class so a reload before the flush keeps it", async () => {
    await h.controller.ready;
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    let release: () => void = () => undefined;
    vi.spyOn(h.repo, "saveSettings").mockImplementation(() => new Promise<void>((r) => { release = r; }));
    let resolved = false;
    const saving = h.controller.settings.save({ level: "class-9" }).then(() => { resolved = true; });
    await flush();
    expect(resolved).toBe(false);
    expect((await h.controller.settings.get()).level).toBe("class-9"); // from the mirror, IDB not yet written
    release();
    await saving;
    expect(resolved).toBe(true);
    vi.unstubAllGlobals();
  });

  it("start watchdog is skipped only for a fresh mock config, re-checked when the timer fires", async () => {
    // cached "mock" but the server never answers: the cache must not exempt the watchdog
    const h2 = setup({ configFails: true, cached: "mock" });
    await h2.controller.ready;
    h2.controller.start();
    h2.setNow(1_000_000 + 3000);
    h2.fire(3000);
    expect(h2.status()).toBe("interrupted");
    // fresh mock config: exempt
    await h.controller.ready; // default setup serves speech "mock"
    h.controller.start();
    h.fire(3000);
    expect(h.status()).toBe("listening");
  });

  it("media ready re-arms the start watchdog (slow permission prompt)", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    h.captures[0]?.options.onMediaReady?.();
    const armed = h.timers.filter((t) => t.ms === 3000 && !t.cancelled);
    expect(armed).toHaveLength(1); // the original was cancelled, one fresh timer remains
  });

  it("late first frame is stamped at the end of the gap; no pushed frame falls inside a gap and times stay increasing", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    h.setNow(1_000_000 + 3000);
    h.fire(3000);
    h.setNow(1_000_000 + 5000);
    const o = h.captures[0]!.options;
    o.onFrame(new Int16Array(1600), 0);
    o.onFrame(new Int16Array(1600), 5100); // what the real capture stamps after the engine's rebase(5100)
    const times = h.speeches[0]!.pushAudio.mock.calls.map((c) => c[1] as number);
    expect(h.captures[0]?.rebase).toHaveBeenCalledWith(5100);
    const gaps = h.controller.getState().gaps;
    expect(gaps).toEqual([{ fromMs: 0, toMs: 5000 }]);
    expect(times[0]).toBe(5000);
    for (const t of times) expect(gaps.some((g) => t >= g.fromMs && t < g.toMs)).toBe(false);
  });

  it("back-dates an interruption (digital silence) but never before the last resume", async () => {
    await h.controller.ready;
    h.controller.start();
    h.setNow(1_000_000 + 30_000);
    h.captures[0]?.options.onInterrupted("track-muted", 20_000);
    h.setNow(1_000_000 + 40_000);
    h.captures[0]?.options.onRecovered();
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 10_000, toMs: 40_000 }]);
    h.setNow(1_000_000 + 45_000);
    h.captures[0]?.options.onInterrupted("track-muted", 20_000); // would start before the resume at 40 s
    h.setNow(1_000_000 + 50_000);
    h.captures[0]?.options.onRecovered();
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 10_000, toMs: 50_000 }]); // merged: starts at 40 s, touching
  });

  it("init applies the class mirror; a failed IndexedDB save reverts it", async () => {
    const store = new Map<string, string>([["rewise:settings-mirror", JSON.stringify({ level: "class-9" })]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const h2 = setup();
    await h2.controller.ready;
    expect((await h2.controller.settings.get()).level).toBe("class-9");
    await h2.controller.attachMaterial(new File(["x"], "n.pdf"));
    store.clear();
    vi.spyOn(h2.repo, "saveSettings").mockRejectedValue(new Error("idb down"));
    await expect(h2.controller.settings.save({ level: "class-8" })).rejects.toThrow();
    expect(store.has("rewise:settings-mirror")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("dispose cancels the start watchdog and drops the capture", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    h.controller.dispose();
    expect(h.timers.filter((t) => t.ms === 3000 && !t.cancelled)).toHaveLength(0);
    expect(h.controller.getInputLevel()).toBe(0);
  });

  it("start watchdog: no frame within 3 s of Start pauses with track-ended and records the gap", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    expect(h.status()).toBe("listening");
    h.setNow(1_000_000 + 3000);
    h.fire(3000);
    expect(h.status()).toBe("interrupted");
    expect(h.deps.log).toHaveBeenCalledTimes(1);
    h.controller.stop();
    await h.waitStatus("report");
    expect((h.analyseCalls[0] as { gaps: unknown }).gaps).toEqual([{ fromMs: 0, toMs: 3000 }]);
  });

  it("start watchdog is cancelled by the first frame", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    h.captures[0]?.options.onFrame(new Int16Array(1600), 0);
    h.fire(3000);
    expect(h.status()).toBe("listening");
  });

  it("start watchdog: a late first frame recovers in place with the gap recorded", async () => {
    h = setup({ speechMode: "live" });
    await h.controller.ready;
    h.controller.start();
    h.setNow(1_000_000 + 3000);
    h.fire(3000);
    expect(h.status()).toBe("interrupted");
    h.setNow(1_000_000 + 5000);
    h.captures[0]?.options.onFrame(new Int16Array(1600), 0);
    expect(h.status()).toBe("listening");
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 0, toMs: 5000 }]);
  });

  it("a capture that throws on start pauses once and logs the error once", async () => {
    const boom = new Error("worklet failed");
    h.deps.createCapture = (options) => {
      const start = vi.fn(async () => { throw boom; });
      const stop = vi.fn(async () => undefined);
      h.captures.push({ options, start, rebase: vi.fn(), stop, ping: vi.fn() });
      return { start, stop, getLevel: () => 0, rebase: vi.fn() } satisfies Capture;
    };
    h.controller.dispose();
    const c = createSessionController(h.deps);
    await c.ready;
    c.start();
    await until(() => expect(c.getState().status).toBe("interrupted"));
    h.fire(3000);
    expect(h.deps.log).toHaveBeenCalledTimes(1);
    expect(h.deps.log).toHaveBeenCalledWith("capture failed", boom);
  });

  it("stopping while interrupted, or before any frame, reports the unheard time as a gap", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    h.captures[0]?.options.onFrame(new Int16Array(1600), 0);
    h.setNow(1_000_000 + 4000);
    h.captures[0]?.options.onInterrupted("track-muted");
    h.setNow(1_000_000 + 9000);
    h.controller.stop();
    await h.waitStatus("report");
    expect((h.analyseCalls[0] as { gaps: unknown }).gaps).toEqual([{ fromMs: 4000, toMs: 9000 }]);

    const h2 = setup();
    await h2.controller.ready;
    h2.controller.start();
    await until(() => expect(h2.speeches[0]?.start).toHaveBeenCalled());
    h2.setNow(1_000_000 + 5000);
    h2.controller.stop();
    await h2.waitStatus("report");
    expect((h2.analyseCalls[0] as { gaps: unknown }).gaps).toEqual([{ fromMs: 0, toMs: 5000 }]);
  });

  it("uses on-screen segments when storage returns fewer, and logs write failures once", async () => {
    const repo = createIdbRepository(new IDBFactory(), "broken");
    vi.spyOn(repo, "appendSegment").mockRejectedValue(new Error("idb down"));
    vi.spyOn(repo, "getSegments").mockResolvedValue([]);
    h = setup({ repo });
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const ev = h.speeches[0]?.events as SpeechEvents;
    ev.onSegment(seg(0, "one two three"));
    ev.onSegment(seg(1, "four five six"));
    h.controller.stop();
    await h.waitStatus("report");
    expect((h.analyseCalls[0] as { segments: unknown[] }).segments).toHaveLength(2);
    expect((h.deps.log as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "storage write failed")).toHaveLength(1);
  });

  it("prompt path: the AudioContext is prepared inside PRIME_CONTINUE and the granted stream is reused", async () => {
    h = setup({ permission: "prompt" });
    await h.controller.ready;
    h.controller.start();
    expect(h.deps.prepareAudio).not.toHaveBeenCalled();
    h.controller.dispatch({ type: "PRIME_CONTINUE" });
    expect(h.deps.prepareAudio).toHaveBeenCalledTimes(1);
    await h.waitStatus("listening");
    expect(h.deps.requestMic).toHaveBeenCalledTimes(1);
    expect(h.captures[0]?.options.prepared).toBe(h.prepared);
    expect(h.prepared.stream).toBe(h.stream);
  });

  it("denied permission disposes the prepared audio", async () => {
    h = setup({ permission: "prompt" });
    (h.deps.requestMic as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("denied"));
    await h.controller.ready;
    h.controller.start();
    h.controller.dispatch({ type: "PRIME_CONTINUE" });
    await until(() => expect(h.controller.getState().permission).toBe("denied"));
    expect(h.prepared.dispose).toHaveBeenCalled();
  });

  it("config fetch at Start times out to Deepgram; frames waiting for the provider keep the newest 30 s and report a gap", async () => {
    h = setup({ configHangs: true });
    h.fire(3000); // startup fetch times out
    await h.controller.ready;
    h.controller.start();
    for (let i = 0; i < 400; i++) h.captures[0]?.options.onFrame(new Int16Array(1600), i * 100);
    h.fire(3000); // Start's fetch times out
    await until(() => expect(h.speeches.map((s) => s.kind)).toEqual(["deepgram"]));
    await until(() => expect(h.speeches[0]?.pushAudio).toHaveBeenCalledTimes(300));
    expect(h.controller.getState().gaps).toEqual([{ fromMs: 0, toMs: 10000 }]);
  });

  it("a Start while the config request is still out is marked against the student's own class", async () => {
    const repo = createIdbRepository(new IDBFactory(), "t" + Math.random());
    await repo.saveSettings({ ...DEFAULT_SETTINGS, level: "class-7" });
    h = setup({ configHangs: true, repo });
    await flush();
    await flush();
    h.controller.start(); // before init finishes: the config request is still out
    await until(() => expect(h.controller.getState().sessionId).not.toBeNull());
    const id = h.controller.getState().sessionId as string;
    await until(async () => expect((await repo.getSession(id))?.level).toBe("class-7"));
  });

  it("fails retryably when the report stream goes quiet for longer than the server's deadline", async () => {
    h = setup({
      analyse: async function* () {
        yield { type: "outline", topics: [], doubts: [] } satisfies ReportEvent;
        await new Promise(() => undefined);
      },
    });
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    h.controller.stop();
    await until(() => expect(h.controller.getState().partial?.outline).not.toBeUndefined());
    await flush();
    expect(ANALYSIS_IDLE_MS).toBeGreaterThan(REPORT_DEADLINE_MS);
    h.fire(ANALYSIS_IDLE_MS);
    await h.waitStatus("failed");
    expect(h.controller.getState().error?.retryable).toBe(true);
  });

  it("keeps a queue of orphans and surfaces the next after finish or discard", async () => {
    const repo = createIdbRepository(new IDBFactory(), "queue");
    for (const [id, t] of [["a", 3], ["b", 2], ["c", 1]] as const) {
      await repo.createSession({ id, startedAt: t, endedAt: null, durationMs: 0, level: "class-9", status: "recording", gaps: [], material: null, doubtCount: 0, title: null });
      await repo.appendSegment(id, seg(0, "some saved words"));
    }
    h = setup({ repo });
    await h.controller.ready;
    expect(h.controller.getOrphan()?.id).toBe("a");
    h.controller.discardOrphan();
    await until(() => expect(h.controller.getOrphan()?.id).toBe("b"));
    h.controller.finishOrphan();
    await h.waitStatus("report");
    await until(() => expect(h.controller.getOrphan()?.id).toBe("c"));
  });

  it("does not notify subscribers for an unchanged interim", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const ev = h.speeches[0]?.events as SpeechEvents;
    ev.onInterim("hello");
    const listener = vi.fn();
    h.controller.subscribe(listener);
    ev.onInterim("hello");
    ev.onInterim("hello");
    expect(listener).not.toHaveBeenCalled();
    ev.onInterim("hello there");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("a straggler from an earlier session is saved to its own session only", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    const oldEvents = h.speeches[0]?.events as SpeechEvents;
    const oldId = h.controller.getState().sessionId as string;
    h.controller.stop();
    await h.waitStatus("report");
    h.controller.dispatch({ type: "CLOSE" });
    h.controller.start();
    await until(() => expect(h.speeches).toHaveLength(2));
    oldEvents.onSegment(seg(7, "late straggler words"));
    expect(h.controller.getState().segments).toEqual([]);
    await until(async () => expect((await h.repo.getSegments(oldId)).map((x) => x.seq)).toEqual([7]));
  });

  const toReport = async (hh: ReturnType<typeof setup>) => {
    await hh.controller.ready;
    hh.controller.start();
    await until(() => expect(hh.speeches[0]?.start).toHaveBeenCalled());
    (hh.speeches[0]?.events as SpeechEvents).onSegment(seg(0, "hello there friend"));
    hh.controller.stop();
    await hh.waitStatus("report");
  };
  const pdf = () => new File(["x"], "notes.pdf", { type: "application/pdf" });
  const digest = { id: "m1", kind: "pdf" as const, fileName: "notes.pdf", title: "T", topics: [] as string[], facts: [], pages: 1 };

  it("an upload still in flight when the student closes the report never sets notes ready", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h = setup({ upload: async () => { await gate; return digest; } });
    await toReport(h);
    const p = h.controller.attachMaterial(pdf());
    h.controller.dispatch({ type: "CLOSE" });
    release();
    await p;
    expect(h.controller.getMaterial().status).toBe("none");
    expect(h.status()).toBe("idle");
  });

  describe("notes still being read when the session starts (owner, 2026-12-13: a long PDF took 105 s)", () => {
    const fact = { id: "f1", text: "Stomata let gases in and out.", topicHint: "Leaves" };
    const read = { ...digest, facts: [fact] };
    const gated = (result: () => Promise<typeof read>) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      return { upload: async () => { await gate; return result(); }, release };
    };
    const recordAndStop = async (hh: ReturnType<typeof setup>) => {
      hh.controller.start();
      await until(() => expect(hh.speeches[0]?.start).toHaveBeenCalled());
      (hh.speeches[0]?.events as SpeechEvents).onSegment(seg(0, "hello there friend"));
      const id = hh.controller.getState().sessionId as string;
      hh.controller.stop();
      await hh.waitStatus("analysing");
      return id;
    };

    it("go on being read and join the session; its report waits for them, and they are saved with it", async () => {
      const g = gated(async () => read);
      h = setup({ upload: g.upload });
      await h.controller.ready;
      const p = h.controller.attachMaterial(pdf());
      const id = await recordAndStop(h);
      await flush();
      expect(h.analyseCalls).toHaveLength(0);
      expect(h.controller.getMaterial().status).toBe("uploading");
      g.release();
      await p;
      await h.waitStatus("report");
      expect(h.analyseCalls).toHaveLength(1);
      expect((h.analyseCalls[0] as AnalyseRequest).material?.facts).toEqual([fact]);
      expect(h.controller.getMaterial()).toEqual({ status: "ready", digest: read });
      await until(async () => expect((await h.repo.getSession(id))?.material?.facts).toEqual([fact]));
    });

    it("read before Stop: the report has them at once", async () => {
      const g = gated(async () => read);
      h = setup({ upload: g.upload });
      await h.controller.ready;
      const p = h.controller.attachMaterial(pdf());
      h.controller.start();
      await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
      g.release();
      await p;
      expect(h.controller.getMaterial().status).toBe("ready");
      (h.speeches[0]?.events as SpeechEvents).onSegment(seg(0, "hello there friend"));
      h.controller.stop();
      await h.waitStatus("report");
      expect((h.analyseCalls[0] as AnalyseRequest).material?.facts).toEqual([fact]);
    });

    it("one that cannot be read: the report goes ahead with the notes read before it, nothing said mid-session", async () => {
      const g = gated(async () => { throw { error: "upstream_unavailable", message: "Could not read that file.", retryable: false }; });
      h = setup({ upload: g.upload });
      await h.controller.ready;
      const p = h.controller.attachMaterial(pdf());
      await recordAndStop(h);
      h.announce.mockClear();
      g.release();
      await p;
      await h.waitStatus("report");
      expect((h.analyseCalls[0] as AnalyseRequest).material).toBeNull();
      expect(h.controller.getMaterial()).toMatchObject({ status: "error", fileName: "notes.pdf" });
      expect(h.announce.mock.calls.map((c) => c[0])).not.toContain("Could not read that file.");
    });

    it("leaving while the report waits: they are read on and saved with the session, its background report uses them, and home stays clear", async () => {
      const g = gated(async () => read);
      h = setup({ upload: g.upload });
      await h.controller.ready;
      const p = h.controller.attachMaterial(pdf());
      const id = await recordAndStop(h);
      h.controller.dispatch({ type: "CLOSE" });
      await h.waitStatus("idle");
      await flush();
      expect(h.analyseCalls).toHaveLength(0);
      g.release();
      await p;
      await until(async () => expect(await h.repo.getReport(id)).toBeTruthy());
      expect(h.analyseCalls).toHaveLength(1);
      expect((h.analyseCalls[0] as AnalyseRequest).material?.facts).toEqual([fact]);
      expect((await h.repo.getSession(id))?.material?.facts).toEqual([fact]);
      expect(h.controller.getMaterial().status).toBe("none");
    });
  });

  it("REANALYSE saves the session as pending, so closing during re-analysis lets the background queue replace the report", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const analyse: ApiClient["analyse"] = async function* (req) {
      calls++;
      if (calls === 2) await gate; // the on-screen re-analysis is slow
      yield { type: "done", report: { ...makeReport(req.sessionId), durationMs: calls * 1000 } } satisfies ReportEvent;
    };
    h = setup({ analyse });
    await toReport(h);
    const id = h.controller.getState().sessionId as string;
    await until(async () => expect((await h.repo.getSession(id))?.status).toBe("analysed"));
    await h.controller.attachMaterial(pdf());
    // The report stays on screen while it is checked again.
    await until(() => expect(h.controller.getState()).toMatchObject({ status: "report", recheck: "checking" }));
    expect(h.controller.getState().report?.durationMs).toBe(1000);
    await until(async () => expect((await h.repo.getSession(id))?.status).toBe("pending-analysis"));
    h.controller.dispatch({ type: "CLOSE" });
    await until(async () => expect((await h.repo.getReport(id))?.durationMs).toBe(3000));
    expect((await h.repo.getSession(id))?.status).toBe("analysed");
    release();
  });

  it("notes added on a report: it stays on screen while checked again, and the new report replaces it", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const analyse: ApiClient["analyse"] = async function* (req) {
      calls++;
      if (calls === 2) await gate;
      yield { type: "done", report: { ...makeReport(req.sessionId), durationMs: calls * 1000 } } satisfies ReportEvent;
    };
    h = setup({ analyse });
    await toReport(h);
    const id = h.controller.getState().sessionId as string;
    await h.controller.attachMaterial(pdf());
    await until(() => expect(h.controller.getState().recheck).toBe("checking"));
    expect(h.controller.getState()).toMatchObject({ status: "report", report: { durationMs: 1000 } });
    h.announce.mockClear();
    release();
    await until(() => expect(h.controller.getState()).toMatchObject({ status: "report", recheck: null, report: { durationMs: 2000 } }));
    expect(h.announce).toHaveBeenCalledWith("Your report is updated.");
    await until(async () => expect((await h.repo.getReport(id))?.durationMs).toBe(2000));
    expect((await h.repo.getSession(id))?.status).toBe("analysed");
  });

  it("notes added on a report, and the check fails: the earlier report stays on screen and saved, and can be tried again", async () => {
    let calls = 0;
    const analyse: ApiClient["analyse"] = async function* (req) {
      calls++;
      if (calls === 2) throw { error: "upstream_unavailable", message: "The model is busy.", retryable: false };
      yield { type: "done", report: { ...makeReport(req.sessionId), durationMs: calls * 1000 } } satisfies ReportEvent;
    };
    h = setup({ analyse });
    await toReport(h);
    const id = h.controller.getState().sessionId as string;
    h.announce.mockClear();
    await h.controller.attachMaterial(pdf());
    await until(() => expect(h.controller.getState().recheck).toBe("failed"));
    expect(h.controller.getState()).toMatchObject({ status: "report", report: { durationMs: 1000 } });
    expect(h.announce).toHaveBeenCalledWith("Couldn't update your report. Your earlier report is still here.");
    // Saved as it was: the library shows the earlier report, not one forever "updating".
    await until(async () => expect((await h.repo.getSession(id))?.status).toBe("analysed"));
    expect((await h.repo.getReport(id))?.durationMs).toBe(1000);

    h.controller.dispatch({ type: "REANALYSE" });
    await until(() => expect(h.controller.getState()).toMatchObject({ recheck: null, report: { durationMs: 3000 } }));
  });

  it("announces notes progress from the engine, only on idle/report/failed screens", async () => {
    await toReport(h);
    h.announce.mockClear();
    await h.controller.attachMaterial(pdf());
    expect(h.announce.mock.calls.map((c) => c[0])).toEqual(["Reading your notes.", "Notes ready. Checking your report again."]);
  });

  it("attachLink trims, adds https://, reports ready and re-analyses an open report", async () => {
    const urls: string[] = [];
    h = setup({ link: async (url) => { urls.push(url); return { ...digest, kind: "link" as const, url, pages: null }; } });
    await toReport(h);
    h.announce.mockClear();
    await h.controller.attachLink("  example.com/notes  ");
    expect(urls).toEqual(["https://example.com/notes"]);
    expect(h.controller.getMaterial().status).toBe("ready");
    expect(h.announce.mock.calls.map((c) => c[0])).toEqual(["Reading your notes.", "Notes ready. Checking your report again."]);
    await until(() => expect(h.analyseCalls).toHaveLength(2));
  });

  it("attachLink shows the link while reading, and the error with its label when it fails", async () => {
    h = setup({ link: async () => { throw { error: "bad_request", message: "That link can't be opened.", retryable: false }; } });
    await h.controller.ready;
    const p = h.controller.attachLink("https://10.0.0.1/x");
    expect(h.controller.getMaterial()).toEqual({ status: "uploading", fileName: "https://10.0.0.1/x", waiting: 0, digest: null });
    await p;
    expect(h.controller.getMaterial()).toEqual({ status: "error", fileName: "https://10.0.0.1/x", message: "That link can't be opened.", digest: null });
  });

  describe("several notes", () => {
    const file = (name: string) => new File(["x"], name, { type: name.endsWith(".pdf") ? "application/pdf" : "image/jpeg" });
    const read = (name: string): MaterialDigest => ({
      ...digest,
      id: `m-${name}`,
      fileName: name,
      title: name,
      facts: [{ id: "f1", text: `fact from ${name}`, topicHint: "T" }],
    });
    const attached = () => attachedMaterial(h.controller.getMaterial());

    it("reads files one after another, combines them, and the report request carries them all", async () => {
      const names: string[] = [];
      h = setup({ upload: async (f) => { names.push(f.name); return read(f.name); } });
      await h.controller.ready;
      const reading: string[] = [];
      const off = h.controller.subscribeMaterial(() => {
        const m = h.controller.getMaterial();
        if (m.status === "uploading") reading.push(`${m.fileName}, ${m.waiting} waiting, ${materialParts(m.digest).length} attached`);
      });
      await h.controller.attachMaterials([file("a.pdf"), file("b.jpg")]);
      off();
      expect(names).toEqual(["a.pdf", "b.jpg"]);
      expect(reading).toEqual(["a.pdf, 1 waiting, 0 attached", "b.jpg, 0 waiting, 1 attached"]);
      expect(h.controller.getMaterial().status).toBe("ready");
      expect(materialParts(attached()).map((p) => p.fileName)).toEqual(["a.pdf", "b.jpg"]);
      expect(h.announce.mock.calls.map((c) => c[0])).toEqual(["Reading 2 notes.", "Notes ready."]);

      await toReport(h);
      const sent = (h.analyseCalls[0] as { material: MaterialDigest }).material;
      expect(sent.facts.map((f) => [f.id, f.text])).toEqual([["f1", "fact from a.pdf"], ["f2", "fact from b.jpg"]]);
      expect(sent.parts?.map((p) => [p.fileName, p.facts.length])).toEqual([["a.pdf", 0], ["b.jpg", 0]]);
      const saved = await h.repo.getSession(h.controller.getState().sessionId as string);
      expect(materialParts(saved?.material).map((p) => p.facts.length)).toEqual([1, 1]);
    });

    it(`stops at ${MAX_MATERIALS} notes and says so`, async () => {
      const names: string[] = [];
      h = setup({ upload: async (f) => { names.push(f.name); return read(f.name); } });
      await h.controller.ready;
      await h.controller.attachMaterials(Array.from({ length: MAX_MATERIALS + 2 }, (_, i) => file(`p${i}.jpg`)));
      expect(names).toHaveLength(MAX_MATERIALS);
      expect(materialParts(attached())).toHaveLength(MAX_MATERIALS);
      expect(h.controller.getMaterial()).toMatchObject({ status: "error", fileName: `p${MAX_MATERIALS}.jpg`, message: `A session can have up to ${MAX_MATERIALS} notes.` });
      names.length = 0;
      await h.controller.attachMaterial(file("more.jpg"));
      expect(names).toEqual([]);
    });

    it("a failed upload keeps the notes read before and after it, and names the one that failed", async () => {
      h = setup({ upload: async (f) => { if (f.name === "bad.pdf") throw { error: "analysis_failed", message: "Could not read that file.", retryable: true }; return read(f.name); } });
      await h.controller.ready;
      await h.controller.attachMaterials([file("a.pdf"), file("bad.pdf"), file("c.jpg")]);
      expect(h.controller.getMaterial()).toMatchObject({ status: "error", fileName: "bad.pdf", message: "Could not read that file." });
      expect(materialParts(attached()).map((p) => p.fileName)).toEqual(["a.pdf", "c.jpg"]);
      expect(h.announce.mock.calls.at(-1)?.[0]).toBe("Couldn't use bad.pdf. Could not read that file.");
    });

    it("removeMaterial takes one note off and leaves the rest", async () => {
      h = setup({ upload: async (f) => read(f.name) });
      await h.controller.ready;
      await h.controller.attachMaterials([file("a.pdf"), file("b.jpg"), file("c.jpg")]);
      h.controller.removeMaterial("m-b.jpg");
      expect(materialParts(attached()).map((p) => p.fileName)).toEqual(["a.pdf", "c.jpg"]);
      h.controller.removeMaterial("m-a.pdf");
      expect(attached()).toMatchObject({ id: "m-c.jpg", fileName: "c.jpg" });
      expect(attached()?.parts).toBeUndefined();
      h.controller.removeMaterial("m-c.jpg");
      expect(h.controller.getMaterial().status).toBe("none");
    });

    it("a session started while a second note is read keeps the first and adds the second once read", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      h = setup({ upload: async (f) => { if (f.name === "slow.pdf") await gate; return read(f.name); } });
      await h.controller.ready;
      await h.controller.attachMaterial(file("a.pdf"));
      const p = h.controller.attachMaterial(file("slow.pdf"));
      h.controller.start();
      release();
      await p;
      expect(h.controller.getMaterial().status).toBe("ready");
      expect(materialParts(attached()).map((p) => p.fileName)).toEqual(["a.pdf", "slow.pdf"]);
    });

    it("on a report, files picked together re-check it once, against all of them", async () => {
      h = setup({ upload: async (f) => read(f.name) });
      await h.controller.attachMaterial(file("first.pdf"));
      await toReport(h);
      await h.controller.attachMaterials([file("b.jpg"), file("c.jpg")]);
      await until(() => expect(h.analyseCalls).toHaveLength(2));
      const sent = (h.analyseCalls[1] as { material: MaterialDigest }).material;
      expect(sent.parts?.map((p) => p.fileName)).toEqual(["first.pdf", "b.jpg", "c.jpg"]);
    });

    it("a saved report opens with its own notes, so they show and more are added to them", async () => {
      h = setup({ upload: async (f) => read(f.name) });
      await h.controller.attachMaterials([file("a.pdf"), file("b.jpg")]);
      await toReport(h);
      const report = h.controller.getState().report as Report;
      h.controller.dispatch({ type: "CLOSE" });
      expect(h.controller.getMaterial().status).toBe("none");
      h.controller.dispatch({ type: "OPEN_REPORT", report });
      await until(() => expect(materialParts(attached()).map((p) => p.fileName)).toEqual(["a.pdf", "b.jpg"]));
    });
  });

  it("a link still in flight when the student closes the report never sets notes ready", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h = setup({ link: async (url) => { await gate; return { ...digest, kind: "link" as const, url, pages: null }; } });
    await toReport(h);
    const p = h.controller.attachLink("https://example.com/a");
    h.controller.dispatch({ type: "CLOSE" });
    release();
    await p;
    expect(h.controller.getMaterial().status).toBe("none");
  });

  it("announces the error message when the upload fails, and nothing while listening", async () => {
    h = setup({ upload: async () => { throw { error: "upstream_unavailable", message: "Could not read that file.", retryable: false }; } });
    await h.controller.ready;
    await h.controller.attachMaterial(pdf());
    expect(h.announce.mock.calls.map((c) => c[0])).toEqual(["Reading your notes.", "Could not read that file."]);
    h.announce.mockClear();
    h.controller.start();
    h.announce.mockClear();
    await h.controller.attachMaterial(pdf());
    expect(h.announce).not.toHaveBeenCalled();
  });

  it("sample resources: canned chunks of about 30 chars with 25 ms spacing; unmapped requests go to the API", async () => {
    const sleeps: number[] = [];
    h.deps.sleep = async (ms) => { sleeps.push(ms); };
    await h.controller.ready;
    h.controller.openSampleReport();
    await h.waitStatus("report");
    const topic = h.controller.getState().report?.topics[0];
    const collect = async (req: unknown) => { const out: string[] = []; for await (const c of h.controller.streamResource(req as never)) out.push(c); return out; };
    const exam = await collect({ kind: "exam-answer", topic, level: "class-10", transcript: "", material: null });
    expect(exam.map((c) => c.length)).toEqual([30, 30]);
    expect(sleeps).toEqual([25, 25]);
    expect((await collect({ kind: "recap", report: h.controller.getState().report, level: "class-10" })).join("")).toBe("recap text");
    await expect(collect({ kind: "practice", topic: { ...topic, id: "t9" }, level: "class-10", transcript: "", material: null })).rejects.toThrow("This works with your own sessions.");
  });

  it("a study tool is made for its own session, even when that report is closed while it is made", async () => {
    h.deps.sleep = async () => {};
    const stream = vi.spyOn(h.deps.api, "streamResource");
    await h.controller.ready;
    h.controller.openSampleReport();
    await h.waitStatus("report");
    const sampleId = h.controller.getState().sessionId!;
    const topic = h.controller.getState().report!.topics[0]!;
    h.controller.tools.make(sampleId, { kind: "exam-answer", topic, level: "class-10", transcript: "", material: null });
    h.controller.dispatch({ type: "CLOSE" });
    await vi.waitFor(() => expect(h.controller.tools.get(sampleId, `exam-answer:${topic.id}`).saved).not.toBeNull());
    expect(h.controller.tools.get(sampleId, `exam-answer:${topic.id}`).saved?.text).toHaveLength(60);
    expect(stream).not.toHaveBeenCalled();
  });

  it("the sample report never reaches the network: unmapped key point, missing file and load failure all throw the plain error", async () => {
    const stream = vi.spyOn(h.deps.api, "streamResource");
    await h.controller.ready;
    h.controller.openSampleReport();
    await h.waitStatus("report");
    const topic = h.controller.getState().report?.topics[0];
    const collect = async (req: unknown) => { for await (const c of h.controller.streamResource(req as never)) void c; };
    const gapFix = { kind: "gap-fix", topic, keyPointId: "t1-k2", level: "class-10", transcript: "", material: null };
    await expect(collect({ ...gapFix, topic: { ...topic, id: "t9" } })).rejects.toThrow("This works with your own sessions.");
    await expect(collect(gapFix)).rejects.toThrow("This works with your own sessions."); // file not in the loader's list
    h.deps.loadSampleResource = async () => { throw new Error("chunk failed"); };
    await expect(collect({ kind: "recap", report: h.controller.getState().report, level: "class-10" })).rejects.toThrow("This works with your own sessions.");
    expect(stream).not.toHaveBeenCalled();
  });

  it("an upload begun on home never attaches to a sample report opened meanwhile", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h = setup({ upload: async () => { await gate; return { id: "m1", kind: "pdf" as const, fileName: "n.pdf", title: "T", topics: [], facts: [], pages: 1 }; } });
    await h.controller.ready;
    const p = h.controller.attachMaterial(new File(["x"], "n.pdf", { type: "application/pdf" }));
    h.controller.openSampleReport();
    await h.waitStatus("report");
    release();
    await p;
    expect(h.controller.getMaterial().status).toBe("none");
    expect(h.status()).toBe("report");
  });

  it("deleting a session aborts and awaits its background analysis; no report is saved afterwards", async () => {
    const repo = createIdbRepository(new IDBFactory(), "bg" + Math.random());
    await repo.createSession({ id: "p1", startedAt: 1, endedAt: 2, durationMs: 1000, level: "class-10", status: "pending-analysis", gaps: [], material: null, doubtCount: 0, title: null });
    let aborted = false;
    let started!: () => void;
    const begun = new Promise<void>((r) => { started = r; });
    const analyse: ApiClient["analyse"] = async function* (req, signal) {
      started();
      await new Promise<void>((res) => signal?.addEventListener("abort", () => { aborted = true; res(); }));
      yield { type: "done", report: makeReport(req.sessionId) } satisfies ReportEvent; // a straggler even after the abort
    };
    h = setup({ repo, analyse });
    await begun;
    await h.controller.history.delete("p1");
    expect(aborted).toBe(true);
    expect(await repo.getReport("p1")).toBeNull();
    expect(await repo.getSession("p1")).toBeNull();
  });

  it("a delete that fails leaves the session eligible for background analysis again", async () => {
    const repo = createIdbRepository(new IDBFactory(), "df" + Math.random());
    await repo.createSession({ id: "p1", startedAt: 1, endedAt: 2, durationMs: 1000, level: "class-10", status: "pending-analysis", gaps: [], material: null, doubtCount: 0, title: null });
    h = setup({ repo, online: false });
    await h.controller.ready;
    vi.spyOn(repo, "deleteSession").mockRejectedValueOnce(new Error("storage"));
    await expect(h.controller.history.delete("p1")).rejects.toThrow("storage");
    h.setOnline(true);
    await until(async () => expect(await repo.getReport("p1")).not.toBeNull());
  });

  it("history: list is analysed+pending newest first; delete removes, closes the open report and notifies; subscribe fires after saveReport", async () => {
    await toReport(h);
    const id = h.controller.getState().sessionId as string;
    const listener = vi.fn();
    h.controller.history.subscribe(listener);
    await until(async () => expect((await h.controller.history.list()).map((r) => r.id)).toEqual([id]));
    await h.controller.history.delete(id);
    expect(h.status()).toBe("idle");
    expect(await h.controller.history.list()).toEqual([]);
    expect(await h.repo.getReport(id)).toBeNull();
    expect(listener).toHaveBeenCalled();
  });

  it("library: organising a session saves it on the phone; deleting the session forgets its pin, category and name", async () => {
    const deps = setup().deps;
    const repo = deps.repo as ReturnType<typeof createIdbRepository>;
    const controller = createSessionController({ ...deps, library: repo });
    await controller.ready;
    await repo.createSession({ id: "s1", startedAt: 1, endedAt: 2, durationMs: 1, level: "class-10", status: "analysed", gaps: [], material: null, doubtCount: 0, title: "T" });
    const physics = await controller.library.addCategory("Physics");
    await controller.library.move("s1", physics.id);
    await controller.library.setPinned("s1", true);
    await controller.library.rename("s1", "Before the test");
    expect(await repo.getLibrary(DEVICE_OWNER)).toMatchObject({ placements: { s1: physics.id }, names: { s1: "Before the test" } });

    await controller.history.delete("s1");
    expect(controller.library.get().library).toMatchObject({ placements: {}, pinned: {}, names: {}, categories: [physics] });
    expect(await repo.getLibrary(DEVICE_OWNER)).toMatchObject({ placements: {}, pinned: {}, names: {} });
  });

  it("history.list excludes the session recording now", async () => {
    await h.controller.ready;
    h.controller.start();
    await until(() => expect(h.speeches[0]?.start).toHaveBeenCalled());
    await flush();
    expect(await h.controller.history.list()).toEqual([]);
  });

  it("history subscribers are told when a saved report lands", async () => {
    const listener = vi.fn();
    await h.controller.ready;
    h.controller.history.subscribe(listener);
    await toReport(h);
    await until(async () => expect((await h.repo.getReport(h.controller.getState().sessionId as string))).not.toBeNull());
    await until(() => expect(listener.mock.calls.length).toBeGreaterThan(0));
  });
});

describe("without an account (guest)", () => {
  const guest = { owner: "device", keepHistory: false };
  async function analysedSession(repo: ReturnType<typeof createIdbRepository>, id: string) {
    await repo.createSession({ id, startedAt: 5, endedAt: 9, durationMs: 4000, level: "class-9", status: "analysed", gaps: [], material: null, doubtCount: 0, title: null });
    await repo.saveReport(makeReport(id));
  }

  it("a reload of the same visit keeps the report; the next visit starts clean (C7)", async () => {
    const repo = createIdbRepository(new IDBFactory(), "guest" + Math.random());
    await analysedSession(repo, "earlier");
    const reloaded = setup({ repo, account: guest, startVisit: () => false });
    await reloaded.controller.ready;
    expect(await repo.getSession("earlier")).not.toBeNull();
    // ...and the student can get back to it: a guest sees this visit's sessions.
    expect((await reloaded.controller.history.list()).map((r) => r.id)).toEqual(["earlier"]);
    reloaded.controller.dispose();

    const next = setup({ repo, account: guest, startVisit: () => true });
    expect(await next.controller.history.list()).toEqual([]); // waits for the launch's clean-up: nothing flashes
    expect(await repo.getSession("earlier")).toBeNull();
  });
});

describe("recap voice", () => {
  const paragraphs = [["Ye core idea hai.", "Well done."]];
  const script = [["ये core idea है.", "Well done."]];
  it("gets the speech script and its voice language from the server", async () => {
    const requests: unknown[] = [];
    const h = setup({ recapSpeech: async (req) => (requests.push(req), { lang: "hi", paragraphs: script }) });
    await h.controller.ready;
    const language = { words: 40, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] };
    expect(await h.controller.prepareRecapVoice({ paragraphs, language })).toEqual({ lang: "hi", paragraphs: script });
    expect(requests).toEqual([{ paragraphs, language }]);
  });

  it("a failed or misaligned speech script falls back to the shown text in English", async () => {
    const offline = setup({ recapSpeech: async () => { throw new ApiRequestError("upstream_unavailable", "offline", true); } });
    await offline.controller.ready;
    expect(await offline.controller.prepareRecapVoice({ paragraphs })).toEqual({ lang: "en", paragraphs });

    const short = setup({ recapSpeech: async () => ({ lang: "hi", paragraphs: [["एक."]] }) });
    await short.controller.ready;
    expect(await short.controller.prepareRecapVoice({ paragraphs })).toEqual({ lang: "en", paragraphs });
  });

  it("the sample report reads its canned speech script and never reaches the network", async () => {
    const recapSpeech = vi.fn(async () => ({ lang: "hi", paragraphs: script }));
    const h = setup({ recapSpeech });
    h.deps.loadSampleResource = async (file) => (file === "g01-recap.speech.txt" ? "ये core idea है. Well done." : null);
    await h.controller.ready;
    h.controller.openSampleReport();
    await h.waitStatus("report");
    expect(await h.controller.prepareRecapVoice({ paragraphs })).toEqual({ lang: "hi", paragraphs: script });
    h.deps.loadSampleResource = async () => null;
    expect(await h.controller.prepareRecapVoice({ paragraphs })).toEqual({ lang: "en", paragraphs });
    expect(recapSpeech).not.toHaveBeenCalled();
  });
});

describe("memory: learning about the student", () => {
  const LONG = "Basically photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai and oxygen bahar jaati hai through the leaves";
  const note = { kind: "speaking" as const, text: 'You say "basically" a lot.', sameAs: null };
  const learnsOneNote = async () => ({ observations: [note], outdated: [] });

  async function sessionToReport(h: ReturnType<typeof setup>, lines: string[] = [LONG]): Promise<string> {
    const before = h.speeches.length;
    h.controller.start();
    await until(() => expect(h.speeches[before]?.start).toHaveBeenCalled());
    const events = h.speeches[before]!.events;
    lines.forEach((text, i) => events.onSegment(seg(i, text)));
    const id = h.controller.getState().sessionId as string;
    h.controller.stop();
    await h.waitStatus("report");
    return id;
  }
  const learned = (h: ReturnType<typeof setup>, id: string) =>
    until(() => expect(["done", "failed"]).toContain(h.controller.memory.get().learning[id]));

  it("learns once from a finished session, keeps the note on this device, and never learns the same session twice", async () => {
    const h = setup({ learn: learnsOneNote });
    await h.controller.ready;
    const id = await sessionToReport(h);
    await learned(h, id);
    expect(h.controller.memory.get().learning[id]).toBe("done");
    expect(h.learnCalls).toHaveLength(1);
    expect(h.learnCalls[0]).toMatchObject({ level: "class-10", report: { sessionId: id }, memories: [] });
    expect(h.learnCalls[0]!.segments.map((s) => s.text)).toEqual([LONG]);
    expect(h.learnCalls[0]!.language?.mix.map((m) => m.lang).sort()).toEqual(["en", "hi"]);
    expect(h.learnCalls[0]!.kinds).toContain("words");
    // The memory page's "How you speak": the session's mix, measured, once it has been learned from.
    await until(() => expect(h.controller.memory.get().usualMix?.sessions).toBe(1));
    expect(h.controller.memory.get().usualMix?.language?.mix.map((m) => m.lang).sort()).toEqual(["en", "hi"]);
    const notes = h.controller.memory.get().items;
    expect(notes).toEqual([expect.objectContaining({ kind: "speaking", text: note.text, source: "learned", sessionIds: [id] })]);
    expect(await h.repo.listMemories("device")).toEqual(notes);
    expect((await h.repo.getSession(id))?.learning).toBe("done");

    h.controller.dispatch({ type: "REANALYSE" });
    await h.waitStatus("report");
    await flush();
    expect(h.learnCalls).toHaveLength(1);
  });

  it("later requests carry the notes: the analysis gets them, resources also get the last result on the topic", async () => {
    const h = setup({ learn: learnsOneNote });
    await h.controller.ready;
    const first = await sessionToReport(h);
    await learned(h, first);
    h.controller.dispatch({ type: "CLOSE" });
    h.setNow(1_000_000 + 2 * 86_400_000);
    const second = await sessionToReport(h);
    const analysed = h.analyseCalls[1] as { student?: { memories: unknown[] } };
    expect(analysed.student?.memories).toEqual([{ kind: "speaking", text: note.text, seen: 1 }]);
    // The second learning call is told how established each note is.
    await learned(h, second);
    expect(h.learnCalls[1]!.memories).toEqual([expect.objectContaining({ kind: "speaking", text: note.text, source: "learned", seen: 1 })]);

    const report = h.controller.getState().report!;
    expect(await h.controller.memory.earlierResults(report)).toEqual({ t1: { sessionId: first, startedAt: 1_000_000, band: 1, missed: [], wrong: [] } });
    const stream = vi.spyOn(h.deps.api, "streamResource");
    for await (const c of h.controller.streamResource({ kind: "practice", topic: report.topics[0]!, level: "class-10", transcript: LONG, material: null })) void c;
    expect(stream.mock.calls[0]![0].student).toEqual({
      memories: [{ kind: "speaking", text: note.text, seen: expect.any(Number) }],
      history: [{ topic: "Photosynthesis", daysAgo: 2, missed: [], wrong: [] }],
      usualLanguage: expect.objectContaining({ words: expect.any(Number) }),
    });
    expect(second).not.toBe(first);
  });

  it("with a live model, learning waits a while after the report, so it never queues in front of Talk it through; closing Talk runs it at once", async () => {
    const h = setup({ learn: learnsOneNote, analysisMode: "live" });
    await h.controller.ready;
    const before = h.speeches.length;
    h.controller.start();
    await until(() => expect(h.speeches[before]?.start).toHaveBeenCalled());
    h.speeches[before]!.events.onSegment(seg(0, LONG));
    const id = h.controller.getState().sessionId as string;
    h.controller.stop();
    await h.waitStatus("report");
    await until(() => expect(h.timers.some((t) => !t.cancelled && t.ms === LEARN_AFTER_REPORT_MS)).toBe(true));
    await flush();
    expect(h.learnCalls).toHaveLength(0);
    // The Talk sheet closes before the wait is over: the report's learning goes now, and only once.
    await h.controller.talk.learn(id);
    await learned(h, id);
    expect(h.learnCalls).toHaveLength(1);
    h.fire(LEARN_AFTER_REPORT_MS);
    await flush();
    expect(h.learnCalls).toHaveLength(1);
  });

  it("memory off: nothing is learned or sent, and the session is marked skipped", async () => {
    const h = setup({ learn: learnsOneNote });
    await h.controller.ready;
    await h.controller.memory.setEnabled(false);
    const id = await sessionToReport(h);
    await until(async () => expect((await h.repo.getSession(id))?.learning).toBe("skipped"));
    expect(h.learnCalls).toHaveLength(0);
    expect((h.analyseCalls[0] as { student?: unknown }).student).toBeUndefined();
    expect(await h.repo.getMemoryPrefs("device")).toEqual({ enabled: false });
  });

  it("Forget everything while a learning call is out throws its answer away and stops what was waiting", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = setup({ learn: async () => { await gate; return learnsOneNote(); } });
    await h.controller.ready;
    await h.controller.memory.add("My own note");
    const id = await sessionToReport(h);
    await until(() => expect(h.controller.memory.get().learning[id]).toBe("learning"));
    await h.controller.memory.forgetAll();
    release();
    await learned(h, id);
    expect(h.controller.memory.get().items).toEqual([]);
    expect((await h.repo.getSession(id))?.learning).toBe("skipped");
  });

  it("memory switched off while a call is out: nothing kept, the session skipped (never stuck as done)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = setup({ learn: async () => { await gate; return learnsOneNote(); } });
    await h.controller.ready;
    const id = await sessionToReport(h);
    await until(() => expect(h.controller.memory.get().learning[id]).toBe("learning"));
    await h.controller.memory.setEnabled(false);
    release();
    await learned(h, id);
    expect(h.controller.memory.get().items).toEqual([]);
    expect((await h.repo.getSession(id))?.learning).toBe("skipped");
  });

  it("a request the server refuses outright is not retried; sessions carry their owner; the call reads at most 3,000 words", async () => {
    const h = setup({ learn: async () => { throw new ApiRequestError("too_large", "That transcript is too long.", false); } });
    await h.controller.ready;
    const long = Array.from({ length: 40 }, (_, i) => `${LONG} ${i}`); // about 1,000 words; the session says it four times
    const id = await sessionToReport(h, [...long, ...long, ...long, ...long]);
    await learned(h, id);
    expect(h.controller.memory.get().learning[id]).toBe("failed");
    const record = await h.repo.getSession(id);
    expect(record?.learning).toBe("skipped");
    expect(record?.owner).toBe("device");
    const words = h.learnCalls[0]!.segments.reduce((n, s) => n + s.text.split(/\s+/).length, 0);
    expect(words).toBeLessThanOrEqual(3000);
    expect(words).toBeGreaterThan(2500);
  });

  it("a failed learning call stays pending and is retried when the phone is back online", async () => {
    let fail = true;
    const h = setup({ learn: async () => { if (fail) throw new ApiRequestError("upstream_unavailable", "offline", true); return learnsOneNote(); } });
    await h.controller.ready;
    const id = await sessionToReport(h);
    await learned(h, id);
    expect(h.controller.memory.get().learning[id]).toBe("failed");
    expect((await h.repo.getSession(id))?.learning).toBe("pending");
    fail = false;
    h.setOnline(true);
    await until(() => expect(h.controller.memory.get().learning[id]).toBe("done"));
    expect(h.controller.memory.get().items).toHaveLength(1);
  });

  it("deleting a session forgets what Rewise learned only from it", async () => {
    const h = setup({ learn: learnsOneNote });
    await h.controller.ready;
    const id = await sessionToReport(h);
    await learned(h, id);
    expect(h.controller.memory.get().items).toHaveLength(1);
    await h.controller.history.delete(id);
    expect(h.controller.memory.get().items).toEqual([]);
    expect(await h.repo.listMemories("device")).toEqual([]);
  });

  it("the student's own notes: add, refuse empty, too many or repeated, forget one, forget everything", async () => {
    const h = setup();
    await h.controller.ready;
    await h.controller.memory.add("  I'm preparing for the   Class 10 boards ");
    expect(h.controller.memory.get().items).toEqual([expect.objectContaining({ kind: "told", source: "student", text: "I'm preparing for the Class 10 boards", sessionIds: [] })]);
    await expect(h.controller.memory.add("   ")).rejects.toThrow("Write something first.");
    await expect(h.controller.memory.add("i'm preparing for the class 10 boards")).rejects.toThrow("already remembers that");
    for (let i = 0; i < 7; i++) await h.controller.memory.add(`Note number ${i}`);
    await expect(h.controller.memory.add("One too many")).rejects.toThrow("up to 8 of your own");
    const first = h.controller.memory.get().items.at(-1)!;
    await h.controller.memory.forget(first.id);
    expect(h.controller.memory.get().items).toHaveLength(7);
    await h.controller.memory.forgetAll();
    expect(h.controller.memory.get().items).toEqual([]);
    expect(await h.repo.listMemories("device")).toEqual([]);
  });

  it("the sample report never teaches Rewise anything and has no earlier results", async () => {
    const h = setup({ learn: learnsOneNote });
    await h.controller.ready;
    await sessionToReport(h);
    h.controller.dispatch({ type: "CLOSE" });
    h.controller.openSampleReport();
    await h.waitStatus("report");
    await flush();
    expect(h.learnCalls).toHaveLength(1);
    expect(await h.controller.memory.earlierResults(h.controller.getState().report!)).toEqual({});
  });

  it("a reopened report's resources get the session's own words and mix from the phone", async () => {
    const h = setup();
    await h.controller.ready;
    const id = await sessionToReport(h);
    h.controller.dispatch({ type: "CLOSE" });
    await flush();
    const report = (await h.repo.getReport(id))!;
    h.controller.dispatch({ type: "OPEN_REPORT", report });
    await h.waitStatus("report");
    const stream = vi.spyOn(h.deps.api, "streamResource");
    const request = { kind: "gap-fix" as const, topic: report.topics[0]!, keyPointId: "k", level: "class-10" as const, transcript: "", material: null, language: { words: 0, mix: [] } };
    for await (const c of h.controller.streamResource(request)) void c;
    const sent = stream.mock.calls[0]![0];
    expect(sent.transcript).toBe(LONG);
    expect(sent.language?.words).toBeGreaterThan(8);
  });

  it("a reopened report shows the notes it was checked against; closing it clears them for the next session (C10)", async () => {
    const h = setup();
    await h.controller.ready;
    const id = await sessionToReport(h);
    h.controller.dispatch({ type: "CLOSE" });
    await flush();
    const digest = { id: "m9", kind: "pdf" as const, fileName: "newton.pdf", title: "Newton's laws", topics: ["Inertia"], facts: [{ id: "f1", text: "A body stays at rest unless a force acts.", topicHint: "Inertia" }], pages: 2 };
    await h.repo.updateSession(id, { material: digest });
    expect(h.controller.getMaterial()).toEqual({ status: "none" });
    h.controller.dispatch({ type: "OPEN_REPORT", report: (await h.repo.getReport(id))! });
    await until(() => expect(h.controller.getMaterial()).toEqual({ status: "ready", digest }));
    h.controller.dispatch({ type: "CLOSE" });
    expect(h.controller.getMaterial()).toEqual({ status: "none" });
  });
});

describe("Talk it through (engine)", () => {
  const sid = "talk-session";
  const words = (n: number, word = "photosynthesis") => Array.from({ length: n }, () => word).join(" ");
  const conversation = (turns: TalkTurn[], over: Partial<Conversation> = {}): Conversation => ({ sessionId: sid, owner: DEVICE_OWNER, turns, startedAt: 1, updatedAt: 2, ...over });
  const turn = (role: "student" | "tutor", text: string, at: number, over: Partial<TalkTurn> = {}): TalkTurn => ({ id: `t${at}`, role, text, at, ...over });

  async function withSession(h: ReturnType<typeof setup>) {
    await h.controller.ready;
    await h.repo.createSession({ id: sid, startedAt: 1, endedAt: 2, durationMs: 1, level: "class-9", status: "analysed", gaps: [], material: null, doubtCount: 0, title: "Photosynthesis", owner: DEVICE_OWNER });
    await h.repo.appendSegment(sid, seg(0, `Photosynthesis mein plant ${words(700, "glucose")}`));
    await h.repo.saveReport(makeReport(sid));
  }

  it("a tutor turn carries the report, the start of the session's words, its language, the conversation's own mix and what Rewise knows", async () => {
    const requests: TutorRequest[] = [];
    const h = setup({ tutor: async function* (r) { requests.push(r); yield { type: "done" as const }; } });
    await withSession(h);
    await h.controller.memory.add("Explain with cricket examples, please.");
    const turns = [
      turn("tutor", "Shuru karein? Ya doubt?", 1, { interrupted: true, said: 13 }),
      turn("student", "Haan, chlorophyll kya karta hai?", 2, { language: { words: 5, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] } }),
    ];
    const events = [];
    for await (const e of h.controller.talk.turn({ sessionId: sid, report: makeReport(sid), turns })) events.push(e);
    expect(events).toEqual([{ type: "done" }]);
    const r = requests[0]!;
    expect(r.level).toBe("class-9");
    expect(r.transcript.split(" ")).toHaveLength(TALK_TRANSCRIPT_WORDS);
    expect(r.transcript.startsWith("Photosynthesis mein plant")).toBe(true);
    expect(r.language?.words).toBeGreaterThan(0);
    expect(r.talkLanguage).toEqual({ words: 5, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] });
    expect(r.student?.memories.map((m) => m.text)).toContain("Explain with cricket examples, please.");
    // A reply cut off goes whole, with how much of it was said.
    expect(r.turns).toEqual([{ role: "tutor", text: "Shuru karein? Ya doubt?", interrupted: true, said: 13 }, { role: "student", text: "Haan, chlorophyll kya karta hai?" }]);
  });

  it("the sample never reaches the network; a failure becomes a plain sentence", async () => {
    const h = setup({
      // eslint-disable-next-line require-yield -- a stream that fails before its first event
      tutor: async function* () {
        throw new ApiRequestError("rate_limited", "Too many requests. Wait a minute and try again.", true);
      },
    });
    await withSession(h);
    const drain = async (sessionId: string) => {
      for await (const e of h.controller.talk.turn({ sessionId, report: makeReport(sessionId), turns: [] })) void e;
    };
    await expect(drain("sample-photosynthesis")).rejects.toThrow("works with your own sessions");
    await expect(drain(sid)).rejects.toThrow("Too many requests");
    h.setOnline(false);
    await expect(drain(sid)).rejects.toThrow("You're offline");
  });

  it("saving stamps the owner and never takes back how far memory has learned; another owner's conversation is not shown", async () => {
    const h = setup();
    await withSession(h);
    await h.repo.saveConversation(conversation([turn("student", "a", 5)], { learnedUntil: 5 }));
    await h.controller.talk.save(conversation([turn("student", "a", 5), turn("tutor", "b", 6)], { owner: "someone-else" }));
    const saved = await h.controller.talk.load(sid);
    expect(saved?.owner).toBe(DEVICE_OWNER);
    expect(saved?.learnedUntil).toBe(5);
    expect(saved?.turns).toHaveLength(2);
    await h.repo.saveConversation(conversation([turn("student", "a", 5)], { owner: "user:other" }));
    expect(await h.controller.talk.load(sid)).toBeNull();
    expect(await h.controller.talk.load("sample-photosynthesis")).toBeNull();
  });

  it("listening opens the microphone at once with the tap's audio; mock speech hears nothing; muting holds back audio and words", async () => {
    const h = setup({ speechMode: "mock" });
    await withSession(h);
    const heard: string[] = [];
    const listener = h.controller.talk.listen({
      prepared: h.prepared,
      events: { onInterim: (t) => heard.push(`interim:${t}`), onSegment: (x) => heard.push(`final:${x.text}`), onInterrupted: () => undefined, onRecovered: () => undefined },
    });
    const capture = h.captures.at(-1)!;
    expect(capture.start).toHaveBeenCalledTimes(1);
    expect(capture.options.prepared).toBe(h.prepared);
    await listener.ready;
    expect(h.speeches.at(-1)?.kind).toBe("fake");
    expect(h.speechOptions.at(-1)).toMatchObject({ silent: true });
    await until(() => expect(h.speeches.at(-1)?.start).toHaveBeenCalled());
    const speech = h.speeches.at(-1)!;
    await flush();
    capture.options.onFrame(new Int16Array(160), 0);
    expect(speech.pushAudio).toHaveBeenCalledTimes(1);
    speech.events.onSegment(seg(0, "why green"));
    listener.setMuted(true);
    capture.options.onFrame(new Int16Array(160), 100);
    speech.events.onSegment(seg(1, "muted words"));
    expect(speech.pushAudio).toHaveBeenCalledTimes(1);
    expect(heard).toEqual(["final:why green", "interim:"]);
    await listener.stop();
    expect(speech.stopped).toBe(true);
    expect(h.deps.wakeLock.release).toHaveBeenCalled();
  });

  it("listening hears the languages spoken in this session, and another tab in front is not an interruption", async () => {
    const h = setup({ speechMode: "live" });
    await withSession(h);
    const none = { onInterim: () => undefined, onSegment: () => undefined, onInterrupted: () => undefined, onRecovered: () => undefined };
    const listener = h.controller.talk.listen({ events: none, sessionId: sid });
    expect(h.speeches.at(-1)?.kind).toBe("deepgram");
    const languages = async () => (h.speechOptions.at(-1) as { languages: Promise<readonly string[]> }).languages;
    // The session is all but entirely English: English, and the student's own languages (none chosen here), so they
    // can switch partway; the server widens English alone to Hindi too, always with the code-switching model.
    expect(await languages()).toEqual(["en"]);
    expect(h.captures.at(-1)!.options.hiddenInterrupts).toBe(false);
    await listener.stop();
    // A Hindi and English session: those two, whatever else the student has chosen.
    const mixed = "talk-hinglish";
    await h.repo.createSession({ id: mixed, startedAt: 1, endedAt: 2, durationMs: 1, level: "class-9", status: "analysed", gaps: [], material: null, doubtCount: 0, title: "Light", owner: DEVICE_OWNER });
    await h.repo.appendSegment(mixed, seg(0, "Light ek energy hai jo straight lines mein travel karti hai aur hum isko dekh sakte hain kyunki ye reflect hoti hai"));
    h.controller.talk.listen({ events: none, sessionId: mixed });
    expect(await languages()).toEqual(["en", "hi"]);
    // Without a session: the student's settings, as for a study session.
    h.controller.talk.listen({ events: none });
    expect(await (h.speechOptions.at(-1) as { languages: Promise<readonly string[]> }).languages).toEqual([]);
  });

  it("a conversation's recogniser connection: lost only after a few seconds down, ok when it is back", async () => {
    const h = setup({ speechMode: "live" });
    await withSession(h);
    const onConnection = vi.fn();
    const none = { onInterim: () => undefined, onSegment: () => undefined, onInterrupted: () => undefined, onRecovered: () => undefined, onConnection };
    h.controller.talk.listen({ events: none, sessionId: sid });
    await until(() => expect(h.speeches.at(-1)?.start).toHaveBeenCalled());
    const events = h.speeches.at(-1)!.events;
    events.onConnectionState("open");
    events.onConnectionState("reconnecting");
    events.onConnectionState("open"); // back within the grace: nothing said
    h.fire(3000);
    expect(onConnection).not.toHaveBeenCalled();
    events.onConnectionState("reconnecting");
    h.fire(3000);
    expect(onConnection).toHaveBeenLastCalledWith("lost");
    events.onConnectionState("open");
    expect(onConnection).toHaveBeenLastCalledWith("ok");
  });

  it("a conversation whose recogniser never connects is shown as lost after the grace", async () => {
    const h = setup({ speechMode: "live" });
    await withSession(h);
    const onConnection = vi.fn();
    const none = { onInterim: () => undefined, onSegment: () => undefined, onInterrupted: () => undefined, onRecovered: () => undefined, onConnection };
    h.controller.talk.listen({ events: none, sessionId: sid });
    h.fire(3000);
    expect(onConnection).toHaveBeenLastCalledWith("lost");
  });

  it("a microphone that will not open says why, in plain words", async () => {
    const h = setup();
    await withSession(h);
    const realCreate = h.deps.createCapture;
    h.deps.createCapture = (options) => ({
      ...realCreate(options),
      start: async () => {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      },
    });
    const none = { onInterim: () => undefined, onSegment: () => undefined, onInterrupted: () => undefined, onRecovered: () => undefined };
    await expect(h.controller.talk.listen({ events: none }).ready).rejects.toThrow("blocked for this site. You can still type your questions.");
    h.deps.createCapture = (options) => ({
      ...realCreate(options),
      start: async () => {
        throw Object.assign(new Error("none"), { name: "NotFoundError" });
      },
    });
    await expect(h.controller.talk.listen({ events: none }).ready).rejects.toThrow("No microphone was found");
  });

  it("a microphone that fails takes its speech stream and wake lock with it; wake locks are counted across listeners", async () => {
    const h = setup();
    await withSession(h);
    const none = { onInterim: () => undefined, onSegment: () => undefined, onInterrupted: () => undefined, onRecovered: () => undefined };
    const realCreate = h.deps.createCapture;
    h.deps.createCapture = (options) => ({ ...realCreate(options), start: async () => { throw Object.assign(new Error("x"), { name: "NotAllowedError" }); } });
    const failing = h.controller.talk.listen({ events: none });
    await expect(failing.ready).rejects.toThrow();
    await until(() => expect(h.speeches.at(-1)?.stopped).toBe(true));
    expect(h.deps.wakeLock.release).toHaveBeenCalledTimes(1);

    h.deps.createCapture = realCreate;
    const release = h.deps.wakeLock.release as ReturnType<typeof vi.fn>;
    release.mockClear();
    const first = h.controller.talk.listen({ events: none });
    const second = h.controller.talk.listen({ events: none }); // a quick Resume while the first is still closing
    await first.stop();
    expect(release).not.toHaveBeenCalled();
    await second.stop();
    await second.stop();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("learns from the new things the student said, once, with the conversation and without hearing notes", async () => {
    const h = setup({ learn: async () => ({ observations: [{ kind: "words", text: 'You say "yaar" a lot.', sameAs: null }], outdated: [] }) });
    await withSession(h);
    const said = `Yaar ${words(25, "matlab")} samjha?`;
    await h.repo.saveConversation(conversation([turn("tutor", "Shuru karein?", 1), turn("student", said, 2), turn("tutor", "Haan.", 3)]));
    await h.controller.talk.learn(sid);
    expect(h.learnCalls).toHaveLength(1);
    const call = h.learnCalls[0]!;
    expect(call.conversation?.map((t) => t.role)).toEqual(["tutor", "student", "tutor"]);
    expect(call.segments.map((x) => x.text)).toEqual([said]);
    expect(call.kinds).not.toContain("hearing");
    expect(h.controller.memory.get().items.map((m) => m.text)).toContain('You say "yaar" a lot.');
    expect(h.controller.memory.get().items.find((m) => m.text.includes("yaar"))?.sessionIds).toEqual([sid]);
    expect((await h.repo.getConversation(sid))?.learnedUntil).toBe(2);
    // Nothing new since: no second call.
    await h.controller.talk.learn(sid);
    expect(h.learnCalls).toHaveLength(1);
  });

  it("does not learn from a conversation with too little said, or with memory off", async () => {
    const h = setup();
    await withSession(h);
    await h.repo.saveConversation(conversation([turn("student", "why green?", 2)]));
    await h.controller.talk.learn(sid);
    expect(h.learnCalls).toHaveLength(0);
    await h.repo.saveConversation(conversation([turn("student", words(30), 2)]));
    await h.controller.memory.setEnabled(false);
    await h.controller.talk.learn(sid);
    expect(h.learnCalls).toHaveLength(0);
  });

  it("deleting the session deletes its conversation", async () => {
    const h = setup();
    await withSession(h);
    await h.controller.talk.save(conversation([turn("student", "hello", 1)]));
    await h.controller.history.delete(sid);
    expect(await h.repo.getConversation(sid)).toBeNull();
  });
});
