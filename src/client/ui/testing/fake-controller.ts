/** A fake SessionController for UI tests. State is set by the test; calls are recorded, not simulated. */
import type { ConfigResponse, PracticeCheckRequest, PracticeCheckResponse, RecapSpeechRequest, ResourceRequest, TutorEvent } from "@shared/api";
import type {
  MaterialAttachState,
  MemorySnapshot,
  RecapVoice,
  SessionController,
  TalkListenEvents,
  TalkListener,
  TalkTurnRequest,
} from "@shared/controller";
import type { Conversation } from "@shared/talk";
import type { EarlierResult } from "@shared/memory";
import { EMPTY_LIBRARY, type LibrarySnapshot, type SessionLibrary } from "@shared/library";
import type { Report } from "@shared/report";
import { INITIAL_SESSION_STATE, type SessionEvent, type SessionState } from "@shared/session";
import { DEFAULT_SETTINGS, type SessionRecord, type Settings } from "@shared/storage";
import type { SessionTools } from "@shared/study-tools";
import { createStudyTools } from "../../session/study-tools";
import {
  addCategory,
  deleteCategory,
  findCategory,
  forgetSession,
  moveSession,
  renameCategory,
  renameSession,
  setPinned,
} from "../../../core/library";

export interface FakeController extends SessionController {
  calls: {
    dispatch: SessionEvent[];
    start: number;
    stop: number;
    resume: number;
    micAllowed: number;
    noVoiceCheck: boolean[];
    endUnheard: number;
    restart: number;
    retryAnalysis: number;
    openSampleReport: number;
    finishOrphan: number;
    discardOrphan: number;
    clearMaterial: number;
    attached: File[];
    removedMaterial: string[];
    links: string[];
    saved: Array<Partial<Settings>>;
    resourceRequests: ResourceRequest[];
    checkRequests: PracticeCheckRequest[];
    voiceRequests: RecapSpeechRequest[];
    deleted: string[];
    memoryEnabled: boolean[];
    memoriesAdded: string[];
    forgotten: string[];
    forgotAll: number;
    talkTurns: TalkTurnRequest[];
    talkSaved: Conversation[];
    talkLearned: string[];
    talkListens: number;
  };
  /** What talk.load resolves with. */
  conversation: Conversation | null;
  /** What each talk.turn yields, in order; an Error in the list is thrown there. */
  tutorEvents: Array<TutorEvent | Error>;
  /** When set, talk.turn waits for this before its first event. */
  tutorGate: Promise<void> | null;
  /** The events of the newest talk.listen call (tests speak through them); null before one. */
  talkEvents: TalkListenEvents | null;
  /** When an Error, the next talk.listen's `ready` rejects with it. */
  micError: Error | null;
  /** Replaces the memory snapshot and notifies memory subscribers. */
  setMemory(patch: Partial<MemorySnapshot>): void;
  /** Replaces the library and notifies library subscribers. Changes made through controller.library apply for real. */
  setLibrary(library: Partial<SessionLibrary>): void;
  /** When set, the next library change rejects with it (then it clears). */
  libraryError: Error | null;
  /** What memory.earlierResults resolves with. */
  earlier: Record<string, EarlierResult>;
  setState(patch: Partial<SessionState>): void;
  setMaterial(m: MaterialAttachState): void;
  setOrphan(o: SessionRecord | null): void;
  setConfig(c: ConfigResponse | null): void;
  setLatestReport(r: Report | null): void;
  /** Replaces the history list (newest first) and notifies history subscribers. */
  setHistory(records: SessionRecord[]): void;
  inputLevel: number;
  resourceChunks: string[];
  resourceError: Error | null;
  /** What checkPractice resolves with; when an Error, it rejects with it. */
  checkResult: PracticeCheckResponse | Error;
  /** When set, streamResource waits for this before yielding its first chunk. */
  resourceGate: Promise<void> | null;
  /** The study tools kept, by session (the phone's store): set one before a test to open a session with tools made. */
  savedTools: Map<string, SessionTools>;
  /** What prepareRecapVoice resolves with; null = the request's own text, voice language "en", no audio. */
  recapVoice: RecapVoice | null;
  /** When set, prepareRecapVoice waits for this first. */
  voiceGate: Promise<void> | null;
}

export function createFakeController(initial: Partial<SessionState> = {}, settings: Partial<Settings> = {}): FakeController {
  let state: SessionState = { ...INITIAL_SESSION_STATE, ...initial };
  let material: MaterialAttachState = { status: "none" };
  let orphan: SessionRecord | null = null;
  let config: ConfigResponse | null = null;
  let latest: Report | null = null;
  let history: SessionRecord[] = [];
  const historyListeners = new Set<() => void>();
  let current: Settings = { ...DEFAULT_SETTINGS, level: "class-10", privacyNoteSeen: true, ...settings };
  const listeners = new Set<() => void>();
  const materialListeners = new Set<() => void>();
  const orphanListeners = new Set<() => void>();
  const memoryListeners = new Set<() => void>();
  let memory: MemorySnapshot = { enabled: true, loaded: true, items: [], learning: {} };
  const libraryListeners = new Set<() => void>();
  let library: LibrarySnapshot = { loaded: true, library: EMPTY_LIBRARY };
  let clock = 1000;
  let ids = 0;
  const notify = (set: Set<() => void>) => set.forEach((l) => l());
  /** Applies a library change the way the engine does (core/library), or rejects with libraryError. */
  const change = async (apply: (lib: SessionLibrary, now: number) => SessionLibrary): Promise<SessionLibrary> => {
    if (c.libraryError) {
      const e = c.libraryError;
      c.libraryError = null;
      throw e;
    }
    const next = apply(library.library, ++clock);
    if (next !== library.library) {
      library = { loaded: true, library: next };
      notify(libraryListeners);
    }
    return next;
  };

  const c: FakeController = {
    calls: {
      dispatch: [],
      start: 0,
      stop: 0,
      resume: 0,
      micAllowed: 0,
      noVoiceCheck: [],
      endUnheard: 0,
      restart: 0,
      retryAnalysis: 0,
      openSampleReport: 0,
      finishOrphan: 0,
      discardOrphan: 0,
      clearMaterial: 0,
      attached: [],
      removedMaterial: [],
      links: [],
      saved: [],
      resourceRequests: [],
      checkRequests: [],
      voiceRequests: [],
      deleted: [],
      memoryEnabled: [],
      memoriesAdded: [],
      forgotten: [],
      forgotAll: 0,
      talkTurns: [],
      talkSaved: [],
      talkLearned: [],
      talkListens: 0,
    },
    conversation: null,
    tutorEvents: [
      { type: "voice", lang: "en" },
      { type: "sentence", text: "Chlorophyll absorbs the light.", speech: "Chlorophyll absorbs the light." },
      { type: "sentence", text: "Want to try saying it back?", speech: "Want to try saying it back?" },
      { type: "done" },
    ],
    tutorGate: null,
    talkEvents: null,
    micError: null,
    talk: {
      load: async () => c.conversation,
      async save(conversation) {
        c.calls.talkSaved.push(conversation);
        c.conversation = conversation;
      },
      async *turn(request) {
        c.calls.talkTurns.push({ ...request, turns: [...request.turns] });
        if (c.tutorGate) await c.tutorGate;
        for (const e of c.tutorEvents) {
          if (e instanceof Error) throw e;
          yield e;
        }
      },
      // The classic conversation: fakes never run the live voice.
      live: async () => null,
      listen(options): TalkListener {
        c.calls.talkListens++;
        c.talkEvents = options.events;
        const error = c.micError;
        const ready = error ? Promise.reject(error) : Promise.resolve();
        ready.catch(() => undefined);
        return { ready, setMuted: () => undefined, getLevel: () => 0, stop: async () => undefined };
      },
      async learn(sessionId) {
        c.calls.talkLearned.push(sessionId);
      },
    },
    earlier: {},
    memory: {
      get: () => memory,
      subscribe(l) {
        memoryListeners.add(l);
        return () => memoryListeners.delete(l);
      },
      async setEnabled(enabled) {
        c.calls.memoryEnabled.push(enabled);
        c.setMemory({ enabled });
      },
      async add(text) {
        c.calls.memoriesAdded.push(text);
        const note = { id: `told-${c.calls.memoriesAdded.length}`, kind: "told" as const, text, source: "student" as const, sessionIds: [], createdAt: 0, updatedAt: 0 };
        c.setMemory({ items: [note, ...memory.items] });
      },
      async forget(id) {
        c.calls.forgotten.push(id);
        c.setMemory({ items: memory.items.filter((m) => m.id !== id) });
      },
      async forgetAll() {
        c.calls.forgotAll++;
        c.setMemory({ items: [] });
      },
      earlierResults: async () => c.earlier,
    },
    setMemory(patch) {
      memory = { ...memory, ...patch };
      notify(memoryListeners);
    },
    libraryError: null,
    library: {
      get: () => library,
      subscribe(l) {
        libraryListeners.add(l);
        return () => libraryListeners.delete(l);
      },
      async addCategory(name) {
        const id = `cat-${++ids}`;
        return findCategory(await change((lib, now) => addCategory(lib, { id, name, now })), id)!;
      },
      async renameCategory(id, name) {
        await change((lib, now) => renameCategory(lib, id, name, now));
      },
      async deleteCategory(id) {
        await change((lib, now) => deleteCategory(lib, id, now));
      },
      async move(sessionId, categoryId) {
        await change((lib, now) => moveSession(lib, sessionId, categoryId, now));
      },
      async setPinned(sessionId, pinned) {
        await change((lib, now) => setPinned(lib, sessionId, pinned, now));
      },
      async rename(sessionId, name) {
        await change((lib, now) => renameSession(lib, sessionId, name, now));
      },
    },
    setLibrary(patch) {
      library = { loaded: true, library: { ...library.library, ...patch } };
      notify(libraryListeners);
    },
    inputLevel: 0.4,
    resourceChunks: ["Photosynthesis is how ", "plants make food."],
    resourceError: null,
    checkResult: { verdict: "correct", feedback: "Well done." },
    resourceGate: null,
    savedTools: new Map(),
    tools: createStudyTools({
      stream: (_sessionId, request, signal) => c.streamResource(request, signal),
      local: {
        getTools: async (id) => c.savedTools.get(id) ?? null,
        saveTools: async (tools) => {
          c.savedTools.set(tools.sessionId, tools);
        },
      },
      now: () => Date.now(),
      keeps: (id) => !id.startsWith("sample-"),
      log: () => undefined,
    }),
    recapVoice: null,
    voiceGate: null,
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispatch(e) {
      c.calls.dispatch.push(e);
    },
    start() {
      c.calls.start++;
    },
    stop() {
      c.calls.stop++;
    },
    resume() {
      c.calls.resume++;
    },
    micAllowed() {
      c.calls.micAllowed++;
    },
    noVoiceCheck(open) {
      c.calls.noVoiceCheck.push(open);
    },
    endUnheard() {
      c.calls.endUnheard++;
    },
    restart() {
      c.calls.restart++;
    },
    retryAnalysis() {
      c.calls.retryAnalysis++;
    },
    getInputLevel: () => c.inputLevel,
    getMaterial: () => material,
    subscribeMaterial(l) {
      materialListeners.add(l);
      return () => materialListeners.delete(l);
    },
    async attachMaterial(file) {
      c.calls.attached.push(file);
    },
    async attachLink(url) {
      c.calls.links.push(url);
    },
    async attachMaterials(files) {
      c.calls.attached.push(...files);
    },
    removeMaterial(id) {
      c.calls.removedMaterial.push(id);
    },
    clearMaterial() {
      c.calls.clearMaterial++;
      material = { status: "none" };
      notify(materialListeners);
    },
    getConfig: () => config,
    getOrphan: () => orphan,
    subscribeOrphan(l) {
      orphanListeners.add(l);
      return () => orphanListeners.delete(l);
    },
    finishOrphan() {
      c.calls.finishOrphan++;
    },
    discardOrphan() {
      c.calls.discardOrphan++;
    },
    settings: {
      get: async () => current,
      save: async (patch) => {
        c.calls.saved.push(patch);
        current = { ...current, ...patch };
      },
    },
    history: {
      list: async () => [...history],
      getReport: async () => null,
      getLatestReport: async () => latest,
      delete: async (id) => {
        c.calls.deleted.push(id);
        history = history.filter((r) => r.id !== id);
        const next = forgetSession(library.library, id, ++clock);
        if (next !== library.library) {
          library = { loaded: true, library: next };
          notify(libraryListeners);
        }
        notify(historyListeners);
      },
      subscribe(l) {
        historyListeners.add(l);
        return () => historyListeners.delete(l);
      },
    },
    openSampleReport() {
      c.calls.openSampleReport++;
    },
    async *streamResource(request) {
      c.calls.resourceRequests.push(request);
      if (c.resourceGate) await c.resourceGate;
      if (c.resourceError) throw c.resourceError;
      for (const chunk of c.resourceChunks) yield chunk;
    },
    async checkPractice(request) {
      c.calls.checkRequests.push(request);
      if (c.checkResult instanceof Error) throw c.checkResult;
      return c.checkResult;
    },
    async prepareRecapVoice(request) {
      c.calls.voiceRequests.push(request);
      if (c.voiceGate) await c.voiceGate;
      return c.recapVoice ?? { lang: "en", paragraphs: request.paragraphs };
    },
    setState(patch) {
      state = { ...state, ...patch };
      notify(listeners);
    },
    setMaterial(m) {
      material = m;
      notify(materialListeners);
    },
    setOrphan(o) {
      orphan = o;
      notify(orphanListeners);
    },
    setConfig(cfg) {
      config = cfg;
    },
    setLatestReport(r) {
      latest = r;
    },
    setHistory(records) {
      history = [...records];
      notify(historyListeners);
    },
  };
  return c;
}
