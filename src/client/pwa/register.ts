/// <reference types="vite-plugin-pwa/client" />
import { captureInstallPrompt } from "./install";
import { isIdleOnHome } from "./idle-probe";
import { startIdleUpdateChecks } from "./idle-update";
import { updateStore } from "./update";

/**
 * Registers the service worker and starts capturing the install prompt.
 * Never reloads the page by itself (registerType "prompt"): a reload would end a live session.
 * Call once from main.tsx, outside React.
 */
export function registerRewiseServiceWorker(): void {
  captureInstallPrompt();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  let registration: ServiceWorkerRegistration | undefined;
  startIdleUpdateChecks({ getRegistration: () => registration, isIdleOnHome: () => isIdleOnHome() });
  whenIdleAfterLoad(() => void import("virtual:pwa-register")
    .then(({ registerSW }) => {
      const updateSW = registerSW({
        onNeedRefresh() {
          updateStore.markReady(() => updateSW(true));
        },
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

/** Runs `fn` once the page has loaded and the main thread is idle, so registration never competes with first paint. */
export function whenIdleAfterLoad(fn: () => void): void {
  const run = () => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: 4000 });
    else setTimeout(fn, 200);
  };
  if (document.readyState === "complete") run();
  else window.addEventListener("load", run, { once: true });
}
