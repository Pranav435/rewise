/** Real (browser) implementations of EngineDeps. Tests use fakes instead. */
import { ConfigResponseSchema } from "@shared/api";
import type { MicPermission } from "@shared/session";
import { createApiClient } from "../api";
import { createCapture, prepareAudio } from "../capture/capture";
import { createWakeLock } from "../capture/wake-lock";
import { ReportSchema } from "@shared/report";
import type { SpeechProvider } from "@shared/speech";
import { createIdbRepository, type LocalRepository } from "../storage/idb";
import type { EngineDeps, RemoteHistory } from "./engine";
import type { LibraryRepository, MemoryRepository } from "@shared/storage";
import { loadSampleResource } from "./sample-resources";

const reportFiles = import.meta.glob("../../../fixtures/reports/g01-photosynthesis.report.json", { import: "default" }) as Record<
  string,
  () => Promise<unknown>
>;

/**
 * The speech adapters are not needed until Start, so they load as their own chunks (prefetched at idle by
 * main.tsx via preloadSessionChunks). This wrapper keeps createSpeech synchronous: start() waits for the
 * chunk, and the engine only pushes audio after start() resolves.
 */
const loadDeepgram = () => import("../speech/deepgram");
const loadFake = () => import("../speech/fake");

/** Warms the chunks a session needs. Safe to call repeatedly; failures are ignored (the tap path retries). */
export function preloadSessionChunks(): void {
  void loadDeepgram().catch(() => undefined);
  void loadFake().catch(() => undefined);
}

function lazySpeech(kind: "deepgram" | "fake", make: () => Promise<SpeechProvider>): SpeechProvider {
  let inner: SpeechProvider | null = null;
  let stopped = false;
  return {
    kind,
    async start(options) {
      inner = await make();
      if (stopped) return;
      await inner.start(options);
    },
    pushAudio(frame, atMs) {
      inner?.pushAudio(frame, atMs);
    },
    async stop() {
      stopped = true;
      await inner?.stop();
    },
  };
}

const CONFIG_KEY = "rewise:config";
/** Set in sessionStorage at a visit's first start: it survives a reload of the tab, not a new tab or a relaunch. */
const VISIT_KEY = "rewise:visit";

/** True at this tab's first start, false on a reload of it. True when sessionStorage is unusable: privacy first. */
function startVisit(): boolean {
  try {
    if (sessionStorage.getItem(VISIT_KEY)) return false;
    sessionStorage.setItem(VISIT_KEY, "1");
    return true;
  } catch {
    return true;
  }
}

const first = <T>(o: Record<string, T>): T => {
  const v = Object.values(o)[0];
  if (!v) throw new Error("Bundled fixture is missing");
  return v;
};

export interface BrowserDepsOptions {
  /** Who is using the app (src/client/account/store.ts). Absent: the device, keeping history. */
  account?: EngineDeps["account"];
  /** A signed-in account's saved reports. */
  remote?: RemoteHistory;
  /** Wraps the phone's memory store (a signed-in account syncs it: src/client/account/memory-sync.ts). */
  wrapMemories?: (local: MemoryRepository) => MemoryRepository;
  /** Wraps the phone's library store (a signed-in account syncs it: src/client/account/library-sync.ts). */
  wrapLibrary?: (local: LibraryRepository) => LibraryRepository;
}

/** `local` is the phone's own store, unwrapped: for launch-time work that must not trigger a sync push. */
export function createBrowserDeps(options: BrowserDepsOptions = {}): EngineDeps & { local: LocalRepository } {
  const repo = createIdbRepository();
  const api = createApiClient();
  return {
    local: repo,
    ...(options.account ? { account: options.account } : {}),
    ...(options.remote ? { remote: options.remote } : {}),
    startVisit,
    repo,
    memories: options.wrapMemories ? options.wrapMemories(repo) : repo,
    library: options.wrapLibrary ? options.wrapLibrary(repo) : repo,
    talk: repo,
    api,
    createCapture,
    prepareAudio,
    createSpeech: (kind, options) =>
      kind === "deepgram"
        ? lazySpeech("deepgram", async () => {
            const { DeepgramProvider } = await loadDeepgram();
            return new DeepgramProvider({ mintToken: async () => api.mintSpeechToken(await options?.languages) });
          })
        : lazySpeech("fake", async () => {
            const { FakeSpeechProvider, fakeOptionsFromSearch } = await loadFake();
            // Talk it through in mock mode hears nothing: replaying a session's fixture would put words in the
            // student's mouth. They type instead.
            return new FakeSpeechProvider({ ...fakeOptionsFromSearch(location.search), ...(options?.silent ? { load: async () => [] } : {}) });
          }),
    clock: {
      now: () => Date.now(),
      every(fn, ms) {
        const id = setInterval(fn, ms);
        return () => clearInterval(id);
      },
      after(fn, ms) {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      },
    },
    announce(message) {
      const el = document.getElementById("rewise-announcer");
      if (!el) return;
      el.textContent = "";
      requestAnimationFrame(() => {
        el.textContent = message;
      });
    },
    focusReportHeading() {
      requestAnimationFrame(() => document.getElementById("report-heading")?.focus());
    },
    vibrate(pattern) {
      navigator.vibrate?.(typeof pattern === "number" ? pattern : [...pattern]);
    },
    online: {
      isOnline: () => navigator.onLine,
      subscribe(listener) {
        window.addEventListener("online", listener);
        return () => window.removeEventListener("online", listener);
      },
    },
    wakeLock: createWakeLock(),
    async queryMicPermission(): Promise<MicPermission> {
      try {
        const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
        return status.state === "granted" ? "granted" : status.state === "denied" ? "denied" : "prompt";
      } catch {
        return "unknown";
      }
    },
    watchMicPermission(listener) {
      let status: PermissionStatus | null = null;
      let stopped = false;
      const onChange = () => {
        if (!status) return;
        listener(status.state === "granted" ? "granted" : status.state === "denied" ? "denied" : "prompt");
      };
      navigator.permissions
        ?.query({ name: "microphone" as PermissionName })
        .then((s) => {
          if (stopped) return;
          status = s;
          s.addEventListener("change", onChange);
        })
        .catch(() => undefined);
      return () => {
        stopped = true;
        status?.removeEventListener("change", onChange);
      };
    },
    async requestMic() {
      // Kept open: capture reuses this stream instead of calling getUserMedia again.
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    },
    randomId: () => crypto.randomUUID(),
    async loadSampleReport() {
      return ReportSchema.parse(await first(reportFiles)());
    },
    loadSampleResource,
    configCache: {
      load() {
        try {
          const parsed = ConfigResponseSchema.safeParse(JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "null"));
          return parsed.success ? parsed.data : null;
        } catch {
          return null;
        }
      },
      save(config) {
        try {
          localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
        } catch {
          /* storage unavailable */
        }
      },
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (message, error) => console.warn(`[rewise] ${message}`, error ?? ""),
  };
}
