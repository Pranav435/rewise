/**
 * Install-prompt store. `beforeinstallprompt` fires once, early, so it is captured at startup
 * (registerRewiseServiceWorker calls captureInstallPrompt) and held until the offer moment.
 */
import { isStandalone, needsIosInstallHint } from "./platform";

/** Chromium's install event; not in lib.dom. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallMode = "android" | "ios";
export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

export interface InstallSnapshot {
  /** A stashed beforeinstallprompt event is available. */
  canPrompt: boolean;
  /** The app is installed (appinstalled fired, or it is running standalone). */
  installed: boolean;
}

export interface InstallStore {
  getSnapshot(): InstallSnapshot;
  subscribe(listener: () => void): () => void;
  /** Shows the native install dialog from the stashed event. The event is single-use. */
  promptInstall(): Promise<InstallOutcome>;
  dispose(): void;
}

export function createInstallStore(win: Window = window): InstallStore {
  let event: BeforeInstallPromptEvent | null = null;
  let snapshot: InstallSnapshot = { canPrompt: false, installed: isStandalone(win) };
  const listeners = new Set<() => void>();
  const set = (next: InstallSnapshot) => {
    if (next.canPrompt === snapshot.canPrompt && next.installed === snapshot.installed) return;
    snapshot = next;
    for (const l of [...listeners]) l();
  };

  const onPrompt = (e: Event) => {
    e.preventDefault(); // hold the mini-infobar back; we offer at the right moment
    event = e as BeforeInstallPromptEvent;
    set({ ...snapshot, canPrompt: true });
  };
  const onInstalled = () => {
    event = null;
    set({ canPrompt: false, installed: true });
  };
  win.addEventListener("beforeinstallprompt", onPrompt);
  win.addEventListener("appinstalled", onInstalled);

  return {
    getSnapshot: () => snapshot,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    async promptInstall() {
      const e = event;
      if (!e) return "unavailable";
      event = null;
      set({ ...snapshot, canPrompt: false });
      try {
        await e.prompt();
        return (await e.userChoice).outcome;
      } catch {
        return "dismissed";
      }
    },
    dispose() {
      win.removeEventListener("beforeinstallprompt", onPrompt);
      win.removeEventListener("appinstalled", onInstalled);
      listeners.clear();
    },
  };
}

let shared: InstallStore | null = null;
/** The app-wide store. Created on first use; registerRewiseServiceWorker makes that happen at startup. */
export function getInstallStore(): InstallStore {
  shared ??= createInstallStore();
  return shared;
}
export function captureInstallPrompt(): void {
  getInstallStore();
}

export interface OfferInput {
  /** SessionState.status */
  status: string;
  report: { status: string; sessionId: string } | null;
  installOfferShown: boolean;
  snapshot: InstallSnapshot;
  iosHint: boolean;
}

/** Which install sheet to open now, or null. Pure: this is the whole policy. */
export function decideInstallOffer(input: OfferInput): InstallMode | null {
  const { status, report, installOfferShown, snapshot, iosHint } = input;
  if (installOfferShown || snapshot.installed) return null;
  if (status !== "report") return null; // never during listening, interrupted, stopping, analysing
  if (!report || report.status !== "complete") return null;
  if (isSampleReport(report)) return null;
  if (snapshot.canPrompt) return "android";
  if (iosHint) return "ios";
  return null;
}

export function isSampleReport(report: { sessionId: string }): boolean {
  return report.sessionId.startsWith("sample-");
}

export { needsIosInstallHint };
