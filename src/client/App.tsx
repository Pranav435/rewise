import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { SessionControllerContext, useSessionController, useSessionState } from "./session/context";
import { markFreshSession } from "./pwa/fresh-report";
import { hasUnsavedText, isSafeToRestart, materialStatus } from "./pwa/auto-update";
import { setBusyProbe, setSafeToRestartProbe } from "./pwa/idle-probe";
import { createHeldState, withHeldState } from "./ui/screen-transition";
import HomeScreen, { readStartIntent } from "./ui/HomeScreen";
import PrimingScreen from "./ui/PrimingScreen";
import SessionScreen from "./ui/SessionScreen";
import {
  currentHomePage,
  currentHomeView,
  currentPageOverScreen,
  hasOpenSheet,
  installNavigation,
  openNewSession,
  screenOf,
  subscribeHomeSubview,
  type HomePage,
} from "./ui/navigation";
import { TopBar } from "./ui/TopBar";
import type { SessionStatus } from "@shared/session";

/** A session is recording: no update checks or downloads. */
const LIVE_STATUSES: ReadonlySet<SessionStatus> = new Set(["priming", "listening", "interrupted", "stopping"]);

const ReportScreen = lazy(() => import("./ui/ReportScreen"));

/** Warms the report chunk so finishing a session never waits on it (called at idle from main.tsx). */
export function preloadScreens(): void {
  void import("./ui/ReportScreen").catch(() => undefined);
}

/**
 * Screens render from a held copy of the session state so a screen swap and the state it shows
 * change in one DOM update (inside a View Transition where supported).
 */
export default function App() {
  const real = useSessionController();
  const held = useMemo(() => createHeldState(real), [real]);
  useEffect(() => held.connect(), [held]);
  const controller = useMemo(() => withHeldState(real, held), [real, held]);
  return (
    <SessionControllerContext.Provider value={controller}>
      <Screens real={real} />
    </SessionControllerContext.Provider>
  );
}

function Screens({ real }: { real: ReturnType<typeof useSessionController> }) {
  const controller = real;
  const state = useSessionState();
  // The "Start session" shortcut opens on a new session, decided before the first frame so the sessions page never
  // flashes first (navigation gives it its history entry once installed). Idempotent, so a repeat call is harmless.
  const [startNew] = useState(() => {
    const yes = readStartIntent();
    if (yes) openNewSession();
    return yes;
  });

  useEffect(() => {
    setBusyProbe(() => LIVE_STATUSES.has(controller.getState().status));
    setSafeToRestartProbe(() =>
      isSafeToRestart({
        status: controller.getState().status,
        material: materialStatus(controller.getMaterial()),
        // A new session being set up counts as open: a restart would land the student on their sessions instead.
        pageOpen: currentHomePage() !== null || currentHomeView() === "new",
        sheetOpen: hasOpenSheet(),
        unsavedText: hasUnsavedText(document),
      }),
    );
  }, [controller]);

  // Only a session that was just recorded is "fresh": not a re-analysis of a reopened report.
  const prevStatus = useRef(state.status);
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = state.status;
    const wasRecording = prev === "listening" || prev === "interrupted" || prev === "stopping";
    if (wasRecording && state.status === "analysing" && state.sessionId) markFreshSession(state.sessionId);
  }, [state.status, state.sessionId]);

  useEffect(() => {
    const nav = installNavigation({
      getStatus: () => controller.getState().status,
      dispatch: (e) => controller.dispatch(e),
      startNew,
    });
    const unsub = controller.subscribe(() => nav.sync());
    return () => {
      unsub();
      nav.dispose();
    };
  }, [controller, startNew]);

  const screen = screenOf(state.status);
  const pageOver = useSyncExternalStore(subscribeHomeSubview, currentPageOverScreen, () => null);
  const covered = pageOver !== null && (screen === "priming" || screen === "report");

  // A new screen starts at its top: the scroll position left by the last one is not its own.
  useLayoutEffect(() => {
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  }, [screen]);

  if (screen === "home") return <HomeScreen />;
  if (screen === "session") return <SessionScreen />;
  return (
    <>
      <Underneath covered={covered}>
        {screen === "priming" ? (
          <PrimingScreen />
        ) : (
          <Suspense fallback={<ReportFallback onBack={() => controller.dispatch({ type: "CLOSE" })} />}>
            <ReportScreen />
          </Suspense>
        )}
      </Underneath>
      {/* The page opened from the screen's top bar: HomeScreen draws whichever one is current. */}
      {covered && <HomeScreen />}
    </>
  );
}

/**
 * A screen that can have a page (Settings, the profile, what Rewise knows) opened over it. It stays mounted, hidden,
 * so Back finds it as it was: the same tab, the same place on the page, focus on what opened the page.
 */
function Underneath({ covered, children }: { covered: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const kept = useRef<{ scroll: number; panels: number[]; opener: HomePage } | null>(null);
  // Noted as the page opens, before React hides the screen: hidden, it has no scroll position left to read.
  useEffect(
    () =>
      subscribeHomeSubview(() => {
        const opener = currentPageOverScreen();
        if (!opener || kept.current || !ref.current) return;
        kept.current = {
          scroll: document.scrollingElement?.scrollTop ?? 0,
          panels: Array.from(ref.current.querySelectorAll<HTMLElement>(".ws-panel"), (p) => p.scrollTop),
          opener,
        };
      }),
    [],
  );
  useLayoutEffect(() => {
    const was = kept.current;
    if (covered || !was || !ref.current) return;
    kept.current = null;
    ref.current.querySelectorAll<HTMLElement>(".ws-panel").forEach((p, i) => {
      p.scrollTop = was.panels[i] ?? 0;
    });
    const root = document.scrollingElement;
    if (root) root.scrollTop = was.scroll;
    ref.current.querySelector<HTMLElement>(`[data-opens="${was.opener}"]`)?.focus({ preventScroll: true });
    if (!root) return;
    // WebKit can still move the page a few frames later to "reveal" the refocused top-bar button, preventScroll or
    // not: Playwright's iPhone WebKit put the report 56 px up (250 to 194) in 3 of 3 runs. Until the student scrolls,
    // taps or types, or a second has passed, a scroll the page makes on its own is put back.
    const INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const hold = () => {
      if (Math.abs(root.scrollTop - was.scroll) > 1) root.scrollTop = was.scroll;
    };
    const release = () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", hold);
      for (const type of INPUT) window.removeEventListener(type, release, true);
    };
    window.addEventListener("scroll", hold, { passive: true });
    for (const type of INPUT) window.addEventListener(type, release, { capture: true, passive: true });
    const timer = setTimeout(release, 1000);
    return release;
  }, [covered]);
  return (
    <div ref={ref} hidden={covered}>
      {children}
    </div>
  );
}

/** Shown while the report chunk loads, so the screen is never blank. */
function ReportFallback({ onBack }: { onBack: () => void }) {
  return (
    <div className="page">
      <TopBar onBack={onBack} backText="Sessions" backLabel="Back to your sessions" />
      <main className="screen">
        <div className="screen__body">
          <h1>Your report</h1>
          <span className="visually-hidden">Preparing your report</span>
          <div className="topic" aria-hidden="true">
            <span className="skel skel--title" />
            <span className="skel skel--bar" />
            <span className="skel" />
          </div>
        </div>
      </main>
    </div>
  );
}

export { App };
