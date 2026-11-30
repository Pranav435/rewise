import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { SessionControllerContext, useSessionController, useSessionState } from "./session/context";
import { markFreshSession } from "./pwa/fresh-report";
import { hasUnsavedText, isSafeToRestart } from "./pwa/auto-update";
import { setBusyProbe, setSafeToRestartProbe } from "./pwa/idle-probe";
import { createHeldState, withHeldState } from "./ui/screen-transition";
import HomeScreen, { readStartIntent } from "./ui/HomeScreen";
import PrimingScreen from "./ui/PrimingScreen";
import SessionScreen from "./ui/SessionScreen";
import { currentHomePage, currentHomeView, hasOpenSheet, installNavigation, openNewSession, screenOf } from "./ui/navigation";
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
        material: controller.getMaterial().status,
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

  switch (screen) {
    case "priming":
      return <PrimingScreen />;
    case "session":
      return <SessionScreen />;
    case "report":
      return (
        <Suspense fallback={<ReportFallback />}>
          <ReportScreen />
        </Suspense>
      );
    default:
      return <HomeScreen />;
  }
}

/** Shown while the report chunk loads, so the screen is never blank. */
function ReportFallback() {
  return (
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
  );
}

export { App };
