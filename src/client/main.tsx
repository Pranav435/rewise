import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { preloadScreens } from "./App";
import { accountApi } from "./account/api";
import { pullMemory, syncedMemories } from "./account/memory-sync";
import { reconcileLibrary, syncedLibrary } from "./account/library-sync";
import { AccountContext, createAccountStore, ownerFor, readAccountBoot } from "./account/store";
import { createSessionController } from "./session/engine";
import { createBrowserDeps, preloadSessionChunks } from "./session/browser-deps";
import { SessionControllerContext } from "./session/context";
import { applyWaitingUpdateAtLaunch } from "./pwa/auto-update";
import { registerRewiseServiceWorker, whenIdleAfterLoad } from "./pwa/register";
import AuthScreen from "./ui/account/AuthScreen";
// Global CSS is linked from index.html so it blocks first paint of the shell, not the app bundle.

// Starts capturing beforeinstallprompt now; the service worker itself registers after load, when idle.
registerRewiseServiceWorker();

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
const reactRoot = createRoot(root);

async function boot(): Promise<void> {
  const accounts = createAccountStore({ api: accountApi });
  // Back from Google: the server set the session cookie; find out who signed in before anything else.
  if (accounts.get().signInOutcome === "ok") await accounts.verify();
  if (accounts.get().signInOutcome) history.replaceState(history.state, "", location.pathname);

  const snapshot = accounts.get();
  if (snapshot.mode === "chooser") {
    reactRoot.render(
      <StrictMode>
        <AccountContext.Provider value={accounts}>
          <AuthScreen />
        </AccountContext.Provider>
      </StrictMode>,
    );
    return;
  }

  const signedIn = snapshot.mode === "signed-in" && snapshot.session !== null;
  const owner = ownerFor(snapshot);
  const deps = createBrowserDeps({
    account: { owner, keepHistory: signedIn },
    ...(signedIn
      ? {
          remote: {
            list: () => accountApi.listReports(),
            get: (id: string) => accountApi.getReport(id),
            put: (report) => accountApi.putReport(report),
            delete: (id: string) => accountApi.deleteReport(id),
          },
          wrapMemories: (local) => syncedMemories(local, owner, accountApi),
          wrapLibrary: (local) => syncedLibrary(local, owner, accountApi),
        }
      : {}),
  });

  if (signedIn) {
    // The profile is the source of truth for class, board and speaking language; the engine reads them from settings.
    const { level, board, speakingLanguages } = snapshot.session!.profile;
    await deps.repo
      .saveSettings({ ...(level ? { level } : {}), board, speakingLanguages })
      .catch(() => undefined);
    // Side by side, so the library adds no wait of its own. The phone's repository, not the syncing wrapper:
    // reconciling must not schedule a push of what it just took from the account.
    await Promise.all([pullMemory(deps.memories, owner, accountApi), reconcileLibrary(deps.local, owner, accountApi)]);
  }

  const controller = createSessionController(deps);
  reactRoot.render(
    <StrictMode>
      <AccountContext.Provider value={accounts}>
        <SessionControllerContext.Provider value={controller}>
          <App />
        </SessionControllerContext.Provider>
      </AccountContext.Provider>
    </StrictMode>,
  );
  void accounts.verify();
}

// A new version downloaded last time and still waiting is switched to before anything is drawn (auto-update.ts):
// the page reloads into it, and the static shell is all the student sees in between.
void applyWaitingUpdateAtLaunch()
  .catch(() => false)
  .then((reloading) => {
    if (!reloading) start();
  });

function start(): void {
  void boot().catch(fallback);
}

function fallback(): void {
  // Accounts must never keep the app from starting: fall back to this phone alone.
  const controller = createSessionController(createBrowserDeps({ account: readAccountBoot().mode === "guest" ? { owner: "device", keepHistory: false } : undefined }));
  reactRoot.render(
    <StrictMode>
      <SessionControllerContext.Provider value={controller}>
        <App />
      </SessionControllerContext.Provider>
    </StrictMode>,
  );
}

// Warm everything a session needs (screens, speech adapters) once the page has loaded and is idle, so the
// Start tap never waits on a chunk. Capture itself is in the entry chunk because the tap must create the
// AudioContext synchronously.
whenIdleAfterLoad(() => {
  preloadScreens();
  preloadSessionChunks();
});
