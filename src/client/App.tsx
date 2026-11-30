import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { SessionControllerContext, useSessionController, useSessionState } from "./session/context";
import { markFreshSession } from "./pwa/fresh-report";
import { hasUnsavedText, isSafeToRestart } from "./pwa/auto-update";
import { setBusyProbe, setSafeToRestartProbe } from "./pwa/idle-probe";
import { createHeldState, withHeldState } from "./ui/screen-transition";
import HomeScreen from "./ui/HomeScreen";
import PrimingScreen from "./ui/PrimingScreen";
import SessionScreen from "./ui/SessionScreen";
import { currentHomePage, hasOpenSheet, installNavigation, screenOf } from "./ui/navigation";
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

  useEffect(() => {
    setBusyProbe(() => LIVE_STATUSES.has(controller.getState().status));
    setSafeToRestartProbe(() =>
      isSafeToRestart({
        status: controller.getState().status,
        material: controller.getMaterial().status,
        pageOpen: currentHomePage() !== null,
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
    });
    const unsub = controller.subscribe(() => nav.sync());
    return () => {
      unsub();
      nav.dispose();
    };
  }, [controller]);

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
