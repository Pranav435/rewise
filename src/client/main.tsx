import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { preloadScreens } from "./App";
import { accountApi } from "./account/api";
import { pullMemory, syncedMemories } from "./account/memory-sync";
import { reconcileLibrary, syncedLibrary } from "./account/library-sync";
import { forgetAccountOnThisPhone } from "./account/local-data";
import { createIdbRepository } from "./storage/idb";
import { AccountContext, createAccountStore, ownerFor, readAccountBoot } from "./account/store";
import { createSessionController } from "./session/engine";
import { createBrowserDeps, preloadSessionChunks } from "./session/browser-deps";
import { SessionControllerContext } from "./session/context";
import { applyWaitingUpdateAtLaunch } from "./pwa/auto-update";
import { registerRewiseServiceWorker, whenIdleAfterLoad } from "./pwa/register";
import AuthScreen from "./ui/account/AuthScreen";
import { ErrorBoundary } from "./ui/ErrorBoundary";
// Global CSS is linked from index.html so it blocks first paint of the shell, not the app bundle.

// Starts capturing beforeinstallprompt now; the service worker itself registers after load, when idle.
registerRewiseServiceWorker();

/** How long launch waits for the account's library and memory before opening on this phone's copy. */
const BOOT_SYNC_BUDGET_MS = 2500;

/** Resolves when `work` settles or after `ms`, whichever is first; `work` carries on either way. */
const withinBudget = (work: Promise<unknown>, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
const reactRoot = createRoot(root);

async function boot(): Promise<void> {
  const accounts = createAccountStore({ api: accountApi, forgetLocal: (owner) => forgetAccountOnThisPhone(createIdbRepository(), owner) });
  // Back from Google: the server set the session cookie; find out who signed in before anything else.
  if (accounts.get().signInOutcome === "ok") await accounts.verify();
  if (accounts.get().signInOutcome) history.replaceState(history.state, "", location.pathname);

  const snapshot = accounts.get();
  if (snapshot.mode === "chooser") {
    reactRoot.render(
      <StrictMode>
        <ErrorBoundary>
          <AccountContext.Provider value={accounts}>
            <AuthScreen />
          </AccountContext.Provider>
        </ErrorBoundary>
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
            getTools: (id: string) => accountApi.getTools(id),
            putTools: (tools) => accountApi.putTools(tools),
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
    // Side by side, so the library adds no wait of its own. The phone's repository, not the syncing wrappers:
    // taking the account's copy must not push it straight back with a newer stamp (that made another phone's next
    // launch replace its own notes, deleting one it had learned offline). On a slow connection the app
    // opens on the phone's copy after a short wait and the account's arrives behind it (shown from the next visit).
    await withinBudget(
      Promise.all([pullMemory(deps.local, owner, accountApi), reconcileLibrary(deps.local, owner, accountApi)]),
      BOOT_SYNC_BUDGET_MS,
    );
  }

  const controller = createSessionController(deps);
  reactRoot.render(
    <StrictMode>
      <ErrorBoundary>
        <AccountContext.Provider value={accounts}>
          <SessionControllerContext.Provider value={controller}>
            <App />
          </SessionControllerContext.Provider>
        </AccountContext.Provider>
      </ErrorBoundary>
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
      <ErrorBoundary>
        <SessionControllerContext.Provider value={controller}>
          <App />
        </SessionControllerContext.Provider>
      </ErrorBoundary>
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
