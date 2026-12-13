import { useEffect, useRef, useState, type RefObject } from "react";
import type { ListenNotice, NoVoiceKind, SessionState } from "@shared/session";
import { useSessionController, useSessionState } from "../session/context";
import { enoughForReport } from "../session/reducer";
import { AudioCheckSheet } from "./AudioCheck";
import { IconMic, IconStop } from "./icons";
import { Sheet } from "./Sheet";

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** What is going wrong with listening, said plainly: a heading-sized line and what to do. */
export const NOTICE_TEXT: Record<ListenNotice, { title: string; detail: string }> = {
  offline: { title: "No internet", detail: "Keep going. Rewise catches up on what you say when you're back online." },
  "offline-losing": { title: "No internet", detail: "Rewise can't hear you until you're back online. Check your Wi-Fi or mobile data." },
  reconnecting: { title: "Reconnecting…", detail: "Keep going. Rewise catches up on what you say in a moment." },
  "reconnecting-losing": { title: "Can't reach Rewise", detail: "What you say now isn't being heard. Check your connection." },
  quiet: { title: "Your voice is faint", detail: "Move the phone closer, or speak up a little." },
};

/** The question asked after 15 s without a word (at the start or part-way through), while listening is paused. */
export const NO_VOICE_TEXT: Record<NoVoiceKind, { title: string; detail: string }> = {
  silent: {
    title: "Rewise can't hear you",
    detail: "Are you speaking? Check the microphone isn't covered or muted, and keep the phone close.",
  },
  "no-words": {
    title: "Rewise can't make out your words",
    detail: "Are you speaking? Move the phone closer and speak a little louder.",
  },
};

/** Seconds until the session ends by itself, from the session clock the screen already shows. */
function secondsLeft(state: SessionState): number | null {
  if (state.noVoiceEndsAtMs === null || state.startedAtMs === null) return null;
  return Math.max(0, Math.ceil((state.noVoiceEndsAtMs - (state.startedAtMs + state.elapsedMs)) / 1000));
}

/**
 * The question, as a popup over the session (owner, 2026-12-13): Rewise can't hear you, are you speaking? Keep
 * listening, check the microphone, or end the session; with no answer it ends by itself. Part-way through, what was
 * said is kept either way.
 */
function NoVoiceSheet({
  state,
  keepRef,
  onKeep,
  onCheck,
  onEnd,
}: {
  state: SessionState;
  keepRef: RefObject<HTMLButtonElement | null>;
  onKeep: () => void;
  onCheck: () => void;
  onEnd: () => void;
}) {
  const kind = state.noVoice as NoVoiceKind;
  const midway = state.segments.length > 0;
  const left = secondsLeft(state);
  const ending = enoughForReport(state)
    ? "you'll get a report of what you said before."
    : "nothing is saved, as there isn't enough for a report yet.";
  return (
    <Sheet title={NO_VOICE_TEXT[kind].title} onClose={onKeep} showClose={false}>
      <div className="no-voice" data-no-voice={kind}>
        <p>{NO_VOICE_TEXT[kind].detail}</p>
        <p className="small muted">
          Listening is paused.{midway ? " What you said before this is saved." : ""}
        </p>
        {left !== null && (
          <p className="small no-voice__ends">
            With no answer, the session ends in {left} s: {ending}
          </p>
        )}
        <div className="no-voice__actions">
          <button ref={keepRef} type="button" className="btn btn--primary" onClick={onKeep}>
            Yes, keep listening
          </button>
          <button type="button" className="btn btn--outline btn--block" onClick={onCheck}>
            <IconMic />
            Check my microphone
          </button>
          <button type="button" className="btn btn--quiet btn--block" onClick={onEnd}>
            End session
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * INVARIANT: nothing here may be a live region, role=status/alert/log, or announce anything while listening: a screen
 * reader's voice would be recorded. The elapsed time, doubt counter and notices are plain text. The one announcement,
 * that nothing was heard, comes from the engine after it has let go of the microphone.
 */
export default function SessionScreen() {
  const controller = useSessionController();
  const state = useSessionState();
  const [peek, setPeek] = useState(false);
  /** The microphone check opened from the no-voice question. */
  const [checking, setChecking] = useState(false);
  /**
   * Answered with keep listening or carry on: the question stays hidden while the microphone opens again (a moment),
   * so it does not flash back before listening resumes. It comes back if listening has not resumed in 3 s.
   */
  const [answered, setAnswered] = useState(false);
  const pulseRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const stopping = state.status === "stopping";
  const interrupted = state.status === "interrupted";
  const noVoice = interrupted ? state.noVoice : null;
  useEffect(() => {
    if (!answered) return;
    const id = window.setTimeout(() => setAnswered(false), 3000);
    return () => window.clearTimeout(id);
  }, [answered]);
  // A new question (or none) starts fresh.
  const [askedAt, setAskedAt] = useState(state.interruptedAtMs);
  if (askedAt !== state.interruptedAtMs) {
    setAskedAt(state.interruptedAtMs);
    setAnswered(false);
    setChecking(false);
  }
  const asking = !!noVoice && !answered;
  const keepListening = () => {
    setAnswered(true);
    controller.resume();
  };
  const openCheck = () => {
    setChecking(true);
    controller.noVoiceCheck(true);
  };
  const closeCheck = () => {
    setChecking(false);
    controller.noVoiceCheck(false);
  };
  const notice = !interrupted && !stopping ? state.notice : null;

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

  // After the mount effect, which focuses Stop. Paused to ask whether they are speaking: the answer button takes focus, so a screen reader lands on it.
  // With the stop sheet open the screen behind is inert: focus moves when it closes.
  useEffect(() => {
    if (asking && !checking && !state.confirmStop) keepRef.current?.focus({ preventScroll: true });
  }, [asking, checking, state.confirmStop]);

  // Listening again: the paused banner's button had focus and is gone, so focus fell to the page and a screen reader
  // would start again from the top. It goes back to Stop, unless the student has already moved it somewhere.
  const wasPaused = useRef(interrupted);
  useEffect(() => {
    const resumed = wasPaused.current && !interrupted;
    wasPaused.current = interrupted;
    if (!resumed || stopping || state.confirmStop) return;
    const active = document.activeElement;
    if (!active || active === document.body) stopRef.current?.focus({ preventScroll: true });
  }, [interrupted, stopping, state.confirmStop]);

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

          {notice && (
            <div className="session__notice" data-notice={notice} key={notice}>
              <p className="session__notice-title">{NOTICE_TEXT[notice].title}</p>
              <p className="session__notice-detail">{NOTICE_TEXT[notice].detail}</p>
            </div>
          )}

          {noVoice ? (
            <div className="session__banner session__banner--ask" data-no-voice={noVoice}>
              <p className="session__ask-title">{NO_VOICE_TEXT[noVoice].title}</p>
              <p className="session__ask-paused">Listening is paused.</p>
            </div>
          ) : (
            interrupted && (
              <div className="session__banner">
                <p>Listening paused. Tap Resume.</p>
                <button type="button" className="btn btn--resume" onClick={() => controller.resume()}>
                  Resume
                </button>
              </div>
            )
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

      {asking && !checking && !state.confirmStop && (
        <NoVoiceSheet state={state} keepRef={keepRef} onKeep={keepListening} onCheck={openCheck} onEnd={() => controller.endUnheard()} />
      )}
      {noVoice && checking && (
        <AudioCheckSheet
          mode="mic"
          onClose={closeCheck}
          followUp={
            state.segments.length > 0
              ? {
                  label: "Carry on with this session",
                  note: "What you said before the pause is saved.",
                  onClick: () => {
                    setChecking(false);
                    keepListening();
                  },
                }
              : {
                  label: "Start again",
                  note: "Nothing was heard yet, so the session starts again from the beginning.",
                  onClick: () => {
                    setChecking(false);
                    controller.restart();
                  },
                }
          }
        />
      )}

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
