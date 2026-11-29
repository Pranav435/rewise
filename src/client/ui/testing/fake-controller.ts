/** A fake SessionController for UI tests. State is set by the test; calls are recorded, not simulated. */
import type { ConfigResponse, RecapSpeechRequest, ResourceRequest } from "@shared/api";
import type { MaterialAttachState, RecapVoice, SessionController } from "@shared/controller";
import type { Report } from "@shared/report";
import { INITIAL_SESSION_STATE, type SessionEvent, type SessionState } from "@shared/session";
import { DEFAULT_SETTINGS, type SessionRecord, type Settings } from "@shared/storage";

export interface FakeController extends SessionController {
  calls: {
    dispatch: SessionEvent[];
    start: number;
    stop: number;
    resume: number;
    retryAnalysis: number;
    openSampleReport: number;
    finishOrphan: number;
    discardOrphan: number;
    clearMaterial: number;
    attached: File[];
    links: string[];
    saved: Array<Partial<Settings>>;
    resourceRequests: ResourceRequest[];
    voiceRequests: RecapSpeechRequest[];
    deleted: string[];
  };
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
  /** When set, streamResource waits for this before yielding its first chunk. */
  resourceGate: Promise<void> | null;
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
  const notify = (set: Set<() => void>) => set.forEach((l) => l());

  const c: FakeController = {
    calls: {
      dispatch: [],
      start: 0,
      stop: 0,
      resume: 0,
      retryAnalysis: 0,
      openSampleReport: 0,
      finishOrphan: 0,
      discardOrphan: 0,
      clearMaterial: 0,
      attached: [],
      links: [],
      saved: [],
      resourceRequests: [],
      voiceRequests: [],
      deleted: [],
    },
    inputLevel: 0.4,
    resourceChunks: ["Photosynthesis is how ", "plants make food."],
    resourceError: null,
    resourceGate: null,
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
    async prepareRecapVoice(request) {
      c.calls.voiceRequests.push(request);
      if (c.voiceGate) await c.voiceGate;
      return c.recapVoice ?? { lang: "en", paragraphs: request.paragraphs, audio: null };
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
