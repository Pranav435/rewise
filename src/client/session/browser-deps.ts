/** Real (browser) implementations of EngineDeps. Tests use fakes instead. */
import { ConfigResponseSchema } from "@shared/api";
import { ReportSchema } from "@shared/report";
import type { MicPermission } from "@shared/session";
import { createApiClient } from "../api";
import { createCapture, prepareAudio } from "../capture/capture";
import { createWakeLock } from "../capture/wake-lock";
import { DeepgramProvider } from "../speech/deepgram";
import { FakeSpeechProvider, fakeOptionsFromSearch } from "../speech/fake";
import { createIdbRepository } from "../storage/idb";
import type { EngineDeps } from "./engine";

const reportFiles = import.meta.glob("../../../fixtures/reports/g01-photosynthesis.report.json", { import: "default" }) as Record<
  string,
  () => Promise<unknown>
>;
const resourceFiles = import.meta.glob("../../../fixtures/resources/g01-exam-answer.txt", {
  query: "?raw",
  import: "default",
}) as Record<string, () => Promise<string>>;

const CONFIG_KEY = "rewise:config";

const first = <T>(o: Record<string, T>): T => {
  const v = Object.values(o)[0];
  if (!v) throw new Error("Bundled fixture is missing");
  return v;
};

export function createBrowserDeps(): EngineDeps {
  const api = createApiClient();
  return {
    repo: createIdbRepository(),
    api,
    createCapture,
    prepareAudio,
    createSpeech: (kind) =>
      kind === "deepgram"
        ? new DeepgramProvider({ mintToken: () => api.mintSpeechToken() })
        : new FakeSpeechProvider(fakeOptionsFromSearch(location.search)),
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
    vibrate(ms) {
      navigator.vibrate?.(ms);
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
    loadSampleExamAnswer: () => first(resourceFiles)(),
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
