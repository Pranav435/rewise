import { useEffect, useRef, useState } from "react";
import { useSessionController, useSessionState } from "../session/context";
import { IconMic, IconStop } from "./icons";
import { Sheet } from "./Sheet";

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * INVARIANT: nothing here may be a live region, role=status/alert/log, or announce anything.
 * The elapsed time and doubt counter are plain text.
 */
export default function SessionScreen() {
  const controller = useSessionController();
  const state = useSessionState();
  const [peek, setPeek] = useState(false);
  const pulseRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const stopping = state.status === "stopping";
  const interrupted = state.status === "interrupted";

  useEffect(() => {
    stopRef.current?.focus({ preventScroll: true });
    const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
    const saved = metas.map((m) => m.content);
    for (const m of metas) m.content = "#000000";
    return () => {
      metas.forEach((m, i) => {
        m.content = saved[i] ?? m.content;
      });
    };
  }, []);

  // Mic-live indicator: ref + transform only, never React state per frame.
  useEffect(() => {
    // Reduced motion: no rAF loop at all. A slow poll keeps the steady "mic live" ring's step current.
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const poll = window.setInterval(() => {
        const level = Math.min(1, Math.max(0, controller.getInputLevel()));
        const step = String(Math.min(3, Math.floor(level * 4)));
        if (levelRef.current && levelRef.current.dataset.level !== step) levelRef.current.dataset.level = step;
      }, 250);
      return () => window.clearInterval(poll);
    }
    let raf = 0;
    const tick = () => {
      const level = Math.min(1, Math.max(0, controller.getInputLevel()));
      if (pulseRef.current) pulseRef.current.style.transform = `scale(${0.3 + level * 0.7})`;
      const step = String(Math.min(3, Math.floor(level * 4)));
      if (levelRef.current && levelRef.current.dataset.level !== step) levelRef.current.dataset.level = step;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [controller]);

  const recent = state.segments.slice(-4);

  return (
    <main className="session">
      <div className="session__inner">
        <div className="session__top">
          <h1 className="session__label" data-state={interrupted ? "paused" : stopping ? "stopping" : "listening"}>
            {interrupted ? "Paused" : stopping ? "Stopping" : "Listening"}
          </h1>
          <div className="level" ref={levelRef} data-level="0" aria-hidden="true">
            <div className="level__ring" />
            <div className="level__pulse" ref={pulseRef} />
            <div className="level__core">
              <IconMic />
            </div>
          </div>
          <p className="session__time">
            <span className="visually-hidden">Elapsed time </span>
            {formatClock(state.elapsedMs)}
          </p>
          <p className="session__count">
            {state.doubtCount > 0 ? `${state.doubtCount} ${state.doubtCount === 1 ? "doubt" : "doubts"} parked` : ""}
          </p>

          {interrupted && (
            <div className="session__banner">
              <p>Listening paused. Tap Resume.</p>
              <button type="button" className="btn btn--resume" onClick={() => controller.resume()}>
                Resume
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn btn--peek"
            aria-expanded={peek}
            aria-controls="peek-panel"
            onClick={() => setPeek((p) => !p)}
          >
            Peek
          </button>
          {peek && (
            <div id="peek-panel" className="session__panel">
              {recent.length === 0 && !state.interim && <p>Nothing heard yet.</p>}
              {recent.map((s) => (
                <p key={s.id}>{s.text}</p>
              ))}
              {state.interim && <p className="interim">{state.interim}</p>}
            </div>
          )}
        </div>

        <div className="session__bottom">
          {state.doubtCount === 0 && !interrupted && !stopping && (
            <p className="session__hint">
              Unsure about something? Say what it is, or say <q>doubt</q>
            </p>
          )}
          <button
            ref={stopRef}
            type="button"
            className="btn btn--stop"
            aria-label={stopping ? "Stopping session" : "Stop session"}
            aria-disabled={stopping}
            onClick={() => {
              if (!stopping) controller.stop();
            }}
          >
            <IconStop />
            {stopping ? "Stopping…" : "Stop"}
          </button>
        </div>
      </div>

      {state.confirmStop && (
        <Sheet title="Stop this session?" onClose={() => controller.dispatch({ type: "CONFIRM_DISMISSED" })} showClose={false}>
          <button type="button" className="btn btn--primary" onClick={() => controller.stop()}>
            Stop and see report
          </button>
          <button
            type="button"
            className="btn btn--outline btn--block"
            onClick={() => controller.dispatch({ type: "CONFIRM_DISMISSED" })}
          >
            Keep studying
          </button>
        </Sheet>
      )}
    </main>
  );
}
