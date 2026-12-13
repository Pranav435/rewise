/**
 * Automatic updates, the way an installed app updates. A new version downloads in the background (the new service
 * worker precaches it while the old one keeps the app running) and is switched to where the student cannot see it:
 *  - when Rewise goes to the background on a resting home screen: the switch and the reload happen out of sight, and
 *    the next time they open it, it is the new version (startAutoApply);
 *  - at launch or on a reload, before anything is drawn, when a new version finished downloading and is waiting
 *    (applyWaitingUpdateAtLaunch).
 * Never during a session, while a report, a page or a sheet is open, with notes attached for the next session, or with
 * something typed and not saved (isSafeToRestart): those wait for the next time. A reload in front of the student
 * would also throw a screen reader back to the top of the page, so nothing here ever reloads a page they are looking
 * at. Nothing is shown or asked either: the student never sees an update, only the new version.
 */
import type { MaterialAttachState } from "@shared/controller";
import type { SessionStatus } from "@shared/session";
import { isSafeToRestartNow } from "./idle-probe";

/** Shown over the app from the moment an update starts until the new version has loaded (see global.css). */
export const UPDATING_CLASS = "rewise-updating";
/** How long the cover may stay once the student is back, if the reload has not happened (a frozen page). */
export const COVER_MAX_MS = 4000;

type Doc = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener" | "documentElement" | "querySelectorAll">;

const TEXT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

/**
 * Something typed into a field: a reload could lose it. Any text field with text in it counts. Comparing with the
 * field's starting value does not work here: React keeps a controlled field's `defaultValue` equal to its value.
 * Pages whose fields start filled (Profile, Settings) block a restart on their own (pageOpen); on a resting home
 * screen every field starts empty.
 */
export function hasUnsavedText(doc: Pick<Document, "querySelectorAll">): boolean {
  for (const el of doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    if (el instanceof HTMLInputElement && !TEXT_TYPES.has(el.type)) continue;
    if (el.disabled || el.readOnly) continue;
    if (el.value.trim() !== "") return true;
  }
  return false;
}

export interface RestartState {
  status: SessionStatus;
  /** Notes attached on home for the next session ("none" when there are none). */
  material: "none" | "uploading" | "ready" | "error";
  /** A page of the account (Profile, Settings, memory) is open over home, or a new session is being set up. */
  pageOpen: boolean;
  sheetOpen: boolean;
  unsavedText: boolean;
}

/** The notes as a restart sees them: notes already read stay attached when the newest upload failed. */
export function materialStatus(m: MaterialAttachState): RestartState["material"] {
  return m.status === "error" && m.digest ? "ready" : m.status;
}

/** Whether restarting the app now loses nothing: resting on home, nothing open, attached or typed. */
export function isSafeToRestart(s: RestartState): boolean {
  return s.status === "idle" && (s.material === "none" || s.material === "error") && !s.pageOpen && !s.sheetOpen && !s.unsavedText;
}

export interface AutoApplyOptions {
  /** A new version is downloaded and waiting. */
  isReady(): boolean;
  /** Called when a new version becomes ready (it may finish downloading while the app is in the background). */
  subscribeReady(listener: () => void): () => void;
  /** Switches to the waiting version and reloads. */
  apply(): Promise<void> | void;
  isSafe(): boolean;
  doc?: Doc;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/**
 * Applies a waiting update when the app goes to the background on a resting home screen, or when one finishes
 * downloading while it is there. The app is covered (a splash in the app's own colours) from that moment, so a phone
 * that freezes the page before the reload lands shows the cover, not the old version, for the moment it takes when
 * the student comes back. Returns a function that stops it.
 */
export function startAutoApply({
  isReady,
  subscribeReady,
  apply,
  isSafe,
  doc = document,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}: AutoApplyOptions): () => void {
  let applying = false;
  let watchdog: unknown = null;
  const uncover = () => {
    applying = false;
    doc.documentElement.classList.remove(UPDATING_CLASS);
  };
  const tryApply = () => {
    if (applying || doc.visibilityState !== "hidden" || !isReady() || !isSafe()) return;
    applying = true;
    doc.documentElement.classList.add(UPDATING_CLASS);
    void Promise.resolve()
      .then(apply)
      .catch(uncover);
  };
  const onVisibility = () => {
    if (doc.visibilityState === "hidden") return tryApply();
    if (!applying) return;
    // Back while the new version is still waiting: no reload is coming, so the app is handed back at once, as it was
    // (measured in Chromium: now and then a waiting version does not take over while the old one is busy). It is
    // tried again the next time the app goes to the background, and at the next launch.
    if (isReady()) {
      if (watchdog !== null) clearTimer(watchdog);
      watchdog = null;
      return uncover();
    }
    // Back after it took over but before the reload landed: give it a moment behind the cover.
    if (watchdog === null) {
      watchdog = setTimer(() => {
        watchdog = null;
        uncover();
      }, COVER_MAX_MS);
    }
  };
  doc.addEventListener("visibilitychange", onVisibility);
  const unsubscribe = subscribeReady(tryApply);
  return () => {
    doc.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
    if (watchdog !== null) clearTimer(watchdog);
  };
}

const RELOADED_AT = "rewise:update-reloaded-at";
/** A second launch-time switch this soon after the last one means it did not take: never loop. */
const RELOAD_GUARD_MS = 30_000;
/** Looking for a waiting version at launch never holds the app back longer than this. */
export const LAUNCH_LOOKUP_MS = 1000;
/**
 * Once the switch is asked for, how long launch waits for it. Measured in Chromium: a launch went from opening to the
 * new version in about 1.5 s all told; a switch that lands later still reloads (lateSwitch).
 */
export const LAUNCH_SWITCH_MS = 2000;

export interface LaunchUpdateDeps {
  serviceWorker?: Pick<ServiceWorkerContainer, "controller" | "getRegistration" | "addEventListener" | "removeEventListener">;
  storage?: Pick<Storage, "getItem" | "setItem">;
  reload?: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  /** A switch that lands after launch stopped waiting: reload into it if nothing would be lost (default). */
  lateSwitch?: () => void;
  /** How this page was reached: "navigate", "reload", "back_forward" (PerformanceNavigationTiming.type). */
  navigationType?: () => string;
}

/**
 * Opening the app and reloading it both start from nothing drawn, so both switch to a waiting version: a reload is
 * where a student expects the new version (on its own, a reload keeps the old one). A back/forward visit of the same
 * window is left alone, and the reload into the new version does not switch again (the 30-second guard).
 * Checking this in a browser: Playwright attaches DevTools to the service worker, which keeps the old one from ever
 * stopping, so the switch looks stuck there; driven with only the page attached, a reload switched in about 1 s.
 */
const LAUNCHES = new Set(["navigate", "reload"]);

function navigationType(): string {
  try {
    return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? "navigate";
  } catch {
    return "navigate";
  }
}

/**
 * At launch or on a reload, before the app draws anything: if a new version finished downloading and is still waiting
 * (the app was never fully closed, another window held the old one, or the page was simply reloaded, which on its own
 * keeps the old version), switches to it and reloads. Resolves true
 * when the page is about to reload (draw nothing), false to start as usual: no update, no service worker yet, a lookup
 * slower than LAUNCH_LOOKUP_MS, a switch slower than LAUNCH_SWITCH_MS (if it lands later, `lateSwitch`), or one
 * already tried moments ago.
 */
export async function applyWaitingUpdateAtLaunch(deps: LaunchUpdateDeps = {}): Promise<boolean> {
  const sw = deps.serviceWorker ?? (typeof navigator !== "undefined" ? navigator.serviceWorker : undefined);
  const storage = deps.storage ?? safeSessionStorage();
  const reload = deps.reload ?? (() => location.reload());
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const lateSwitch = deps.lateSwitch ?? (() => (isSafeToRestartNow() ? reload() : undefined));
  if (!sw?.controller) return false; // first visit: nothing to switch from
  if (!LAUNCHES.has((deps.navigationType ?? navigationType)())) return false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let asked = false;
    const onChange = () => {
      if (!settled) return finish(true);
      lateSwitch(); // the app already started on the old version: never leave it running under the new one
    };
    const finish = (reloading: boolean) => {
      if (settled) return;
      settled = true;
      clearTimer(timer);
      if (!asked) sw.removeEventListener("controllerchange", onChange);
      if (reloading) reload();
      resolve(reloading);
    };
    // A registration lookup that never answers included: the app always starts.
    let timer = setTimer(() => finish(false), LAUNCH_LOOKUP_MS);
    void (async () => {
      try {
        const last = Number(storage?.getItem(RELOADED_AT) ?? 0);
        if (Number.isFinite(last) && now() - last < RELOAD_GUARD_MS) return finish(false);
        const waiting = (await sw.getRegistration())?.waiting;
        if (!waiting || settled) return finish(false);
        storage?.setItem(RELOADED_AT, String(now()));
        clearTimer(timer);
        timer = setTimer(() => finish(false), LAUNCH_SWITCH_MS);
        asked = true;
        sw.addEventListener("controllerchange", onChange, { once: true });
        waiting.postMessage({ type: "SKIP_WAITING" });
      } catch {
        finish(false);
      }
    })();
  });
}

function safeSessionStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}
