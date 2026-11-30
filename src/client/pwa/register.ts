/// <reference types="vite-plugin-pwa/client" />
import { startAutoApply, UPDATING_CLASS } from "./auto-update";
import { captureInstallPrompt } from "./install";
import { isBusy, isSafeToRestartNow } from "./idle-probe";
import { startUpdateChecks } from "./idle-update";
import { updateStore } from "./update";

/**
 * Registers the service worker, starts capturing the install prompt, and keeps the app up to date on its own: it looks
 * for new versions often (idle-update.ts) and switches to one only where the student cannot see it (auto-update.ts).
 * The service worker never takes over by itself (registerType "prompt"): a reload in the middle of something would
 * end a live session. Call once from main.tsx, outside React.
 */
export function registerRewiseServiceWorker(): void {
  captureInstallPrompt();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  let registration: ServiceWorkerRegistration | undefined;
  startUpdateChecks({ getRegistration: () => registration, isBusy });
  // Once a new version has taken over this page (switched here, or from another window of the app), the page reloads
  // into it: at once when the student asked or the update cover is still up (a phone froze the page on its way to the
  // background, and the takeover lands as they come back), otherwise the next time it is in the background and safe
  // to restart. Never in front of a live session in another window.
  let reloadPending = false;
  const reloadWhenQuiet = () => {
    if (!reloadPending || !isSafeToRestartNow()) return;
    const covered = document.documentElement.classList.contains(UPDATING_CLASS);
    if (covered || document.visibilityState === "hidden") window.location.reload();
  };
  document.addEventListener("visibilitychange", reloadWhenQuiet);
  // A takeover is a change of controlling worker after the first: the first worker claiming a fresh page is not an
  // update. Watched here rather than through the plugin's "controlling" event, which says isUpdate only when the page
  // already had a worker when it registered (so a first visit that stays open never reloaded into the new version).
  let controlled = Boolean(navigator.serviceWorker.controller);
  /** A new version took over this page after it started (it runs old code until it reloads). */
  let takenOver = false;
  /** The page is going away: loads cut short now are not a sign of old code. */
  let leaving = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    takenOver = true;
    if (updateStore.askedNow()) return window.location.reload();
    reloadPending = true;
    reloadWhenQuiet();
  });
  // Old code under a new version asks for chunks the new deploy no longer has: a screen that fails to load reloads
  // into the new version (once a minute at most), unless a session is live. Only on a page a new version took over:
  // a load cut short because the page is leaving (a navigation, the Google sign-in) must never turn into a reload.
  window.addEventListener("pagehide", () => (leaving = true));
  window.addEventListener("pageshow", () => (leaving = false));
  window.addEventListener("vite:preloadError", (event) => {
    if (!takenOver || leaving || isBusy() || !reloadOnceAMinute()) return;
    event.preventDefault();
    window.location.reload();
  });
  startAutoApply({
    // Ready only while a version is really waiting: once another window has switched, there is nothing to apply here.
    isReady: () => updateStore.getSnapshot() && Boolean(registration?.waiting),
    subscribeReady: (l) => updateStore.subscribe(l),
    apply: () => updateStore.apply(),
    isSafe: isSafeToRestartNow,
  });
  // The switch: the waiting worker is told to take over, and the takeover listener above reloads. Sent straight to it
  // (measured: through the plugin, a waiting worker sometimes never got the message and stayed waiting), and sent
  // again if nothing has happened 3 s later while the app is still in the background.
  const skipWaiting = async (): Promise<void> => {
    const waiting = registration?.waiting ?? (await navigator.serviceWorker.getRegistration())?.waiting;
    if (!waiting) return;
    waiting.postMessage({ type: "SKIP_WAITING" });
    setTimeout(() => {
      if (registration?.waiting === waiting && document.visibilityState === "hidden") waiting.postMessage({ type: "SKIP_WAITING" });
    }, 3000);
  };
  whenIdleAfterLoad(() => void import("virtual:pwa-register")
    .then(({ registerSW }) => {
      registerSW({
        onNeedRefresh() {
          updateStore.markReady(skipWaiting);
        },
        // Given so the plugin never reloads by itself; the takeover is handled above.
        onNeedReload() {},
        onRegisteredSW(_url, reg) {
          registration = reg;
        },
        onRegisterError(error) {
          console.warn("[rewise] service worker registration failed", error);
        },
      });
    })
    .catch((error) => console.warn("[rewise] service worker unavailable", error)));
}

const CHUNK_RELOADED_AT = "rewise:chunk-reloaded-at";
function reloadOnceAMinute(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOADED_AT) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(CHUNK_RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/** Runs `fn` once the page has loaded and the main thread is idle, so registration never competes with first paint. */
export function whenIdleAfterLoad(fn: () => void): void {
  const run = () => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: 4000 });
    else setTimeout(fn, 200);
  };
  if (document.readyState === "complete") run();
  else window.addEventListener("load", run, { once: true });
}
