/// <reference types="vite-plugin-pwa/client" />
import { captureInstallPrompt } from "./install";
import { updateStore } from "./update";

/**
 * Registers the service worker and starts capturing the install prompt.
 * Never reloads the page by itself (registerType "prompt"): a reload would end a live session.
 * Call once from main.tsx, outside React.
 */
export function registerRewiseServiceWorker(): void {
  captureInstallPrompt();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void import("virtual:pwa-register")
    .then(({ registerSW }) => {
      const updateSW = registerSW({
        onNeedRefresh() {
          updateStore.markReady(() => updateSW(true));
        },
        onRegisterError(error) {
          console.warn("[rewise] service worker registration failed", error);
        },
      });
    })
    .catch((error) => console.warn("[rewise] service worker unavailable", error));
}
