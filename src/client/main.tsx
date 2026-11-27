import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { preloadScreens } from "./App";
import { createSessionController } from "./session/engine";
import { createBrowserDeps, preloadSessionChunks } from "./session/browser-deps";
import { SessionControllerContext } from "./session/context";
import { registerRewiseServiceWorker, whenIdleAfterLoad } from "./pwa/register";
// Global CSS is linked from index.html so it blocks first paint of the shell, not the app bundle.

// Starts capturing beforeinstallprompt now; the service worker itself registers after load, when idle.
registerRewiseServiceWorker();

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
const controller = createSessionController(createBrowserDeps());
createRoot(root).render(
  <StrictMode>
    <SessionControllerContext.Provider value={controller}>
      <App />
    </SessionControllerContext.Provider>
  </StrictMode>,
);

// Warm everything a session needs (screens, speech adapters) once the page has loaded and is idle, so the
// Start tap never waits on a chunk. Capture itself is in the entry chunk because the tap must create the
// AudioContext synchronously.
whenIdleAfterLoad(() => {
  preloadScreens();
  preloadSessionChunks();
});
