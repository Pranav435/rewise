import { lazy, Suspense, useEffect } from "react";
import { useSessionController, useSessionState } from "./session/context";
import HomeScreen from "./ui/HomeScreen";
import PrimingScreen from "./ui/PrimingScreen";
import SessionScreen from "./ui/SessionScreen";
import { installNavigation, screenOf } from "./ui/navigation";
import { useTransitioned } from "./ui/viewTransition";

const ReportScreen = lazy(() => import("./ui/ReportScreen"));

export default function App() {
  const controller = useSessionController();
  const state = useSessionState();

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

  const screen = useTransitioned(screenOf(state.status));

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
