import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Settings, SessionRecord } from "@shared/storage";
import { useMaterialState, useMemory, useOrphan, useSessionController } from "../session/context";
import { MemoryCard } from "./memory/MemoryCards";
import { IconBack, IconChevron, IconMic, IconTurn } from "./icons";
import { closeHomeSubview, isHomeSubviewOpen, openHomeSubview, subscribeHomeSubview } from "./navigation";
import { SessionRows } from "./history/SessionList";
import { useDeleteSession } from "./history/useDeleteSession";
import { useSessionHistory } from "./history/useSessionHistory";
import { UpdateReady } from "./install/UpdateReady";
import { SOURCE_FILE_INPUT_ID, SourcesPanel } from "./workspace/SourcesPanel";
import { StudioPanel } from "./workspace/StudioPanel";
import { LogoMark, Workspace, useWorkspace } from "./workspace/Workspace";

/**
 * index.html paints a static copy of this screen's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). The flag below lets React's first frame and the shell agree
 * before IndexedDB answers, so nothing shifts when React takes over. Anything that waits on IndexedDB (the class
 * chip, the sessions list) renders where it cannot push the shell's content down.
 */
const HOME_ROWS = 3;
const NOTE_SEEN_KEY = "rewise:privacy-note-seen";
function rememberNoteSeen(): void {
  try {
    localStorage.setItem(NOTE_SEEN_KEY, "1");
  } catch {
    /* storage unavailable */
  }
}

function formatStart(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ClassPicker({ current, onDone }: { current: Level | null; onDone: (saved: Level | null) => void }) {
  const controller = useSessionController();
  const [value, setValue] = useState<Level | null>(current);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!value) return;
    setSaving(true);
    try {
      await controller.settings.save({ level: value });
      onDone(value);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="screen__body">
        <div className="onboard-head">
          <LogoMark />
          <h1 className="picker-title">Which class are you in?</h1>
          <p className="muted">Rewise checks your explanations at this level. You can change it later.</p>
        </div>
        <fieldset className="radio-list" aria-label="Class">
          {LEVELS.map((l) => (
            <label key={l} className="radio">
              <input type="radio" name="level" value={l} checked={value === l} onChange={() => setValue(l)} />
              <span className="radio__dot" aria-hidden="true" />
              <span>{LEVEL_LABELS[l]}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="screen__actions">
        <button type="button" className="btn btn--primary" disabled={!value || saving} onClick={save}>
          Save
        </button>
        {current && (
          <button type="button" className="btn btn--quiet" onClick={() => onDone(null)}>
            Cancel
          </button>
        )}
      </div>
    </>
  );
}

/** NotebookLM-style suggestion cards. Each one is a real action, never a canned prompt. */
function Suggestions({ onSample, onLast }: { onSample: (() => void) | null; onLast: (() => void) | null }) {
  const controller = useSessionController();
  const ws = useWorkspace();
  return (
    <div className="suggestions">
      <button type="button" className="suggestion" onClick={() => controller.start()}>
        <span>Explain a topic out loud</span>
        <IconTurn />
      </button>
      {onSample && (
        <button type="button" className="suggestion" onClick={onSample}>
          <span>See a sample report</span>
          <IconTurn />
        </button>
      )}
      {onLast && (
        <button type="button" className="suggestion" onClick={onLast}>
          <span>Open your last report</span>
          <IconTurn />
        </button>
      )}
      <button
        type="button"
        className="suggestion"
        onClick={() => {
          ws.show("sources");
          document.getElementById(SOURCE_FILE_INPUT_ID)?.click();
        }}
      >
        <span>Add notes to check against</span>
        <IconTurn />
      </button>
    </div>
  );
}

/** The Start bar docked under the main panel (on phones, above the tab bar on every tab). */
function StartBar({ startIntent, startRef }: { startIntent: boolean; startRef: React.RefObject<HTMLButtonElement | null> }) {
  const controller = useSessionController();
  const material = useMaterialState();
  const ws = useWorkspace();
  return (
    <div className="start-bar">
      {startIntent && (
        <p id="start-hint" className="small muted">
          Tap Start when you're ready
        </p>
      )}
      {material.status === "ready" && (
        <button type="button" className="start-bar__source" onClick={() => ws.show("sources")}>
          1 source attached
        </button>
      )}
      <button
        type="button"
        className="btn btn--primary start-btn"
        ref={startRef}
        aria-describedby={startIntent ? "start-hint" : undefined}
        onClick={() => controller.start()}
      >
        <span className="start-btn__mic" aria-hidden="true">
          <IconMic />
        </span>
        Start session
      </button>
    </div>
  );
}

export default function HomeScreen() {
  const controller = useSessionController();
  const orphan = useOrphan();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [config, setConfig] = useState<ConfigResponse | null>(() => controller.getConfig());
  const [editingLevel, setEditingLevel] = useState(false);
  // True only when the static shell showed its privacy note; false in tests and after React has taken over.
  // The shell's note exists in the DOM even for returning users (index.html hides it with .note-seen), so
  // existence alone would make React render the note and then remove it: a layout shift (CLS 0.144).
  const [shellNote, setShellNote] = useState(
    () => document.getElementById("shell-note") !== null && !document.documentElement.classList.contains("note-seen"),
  );
  const showNote = settings ? !settings.privacyNoteSeen : shellNote;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sessionsHeadingRef = useRef<HTMLHeadingElement>(null);
  const seeAllRef = useRef<HTMLButtonElement>(null);
  const allView = useSyncExternalStore(subscribeHomeSubview, isHomeSubviewOpen, () => false);
  const wasAllView = useRef(allView);
  const history = useSessionHistory(allView ? Infinity : HOME_ROWS);
  const sessions = history.sessions;
  const del = useDeleteSession(history.refresh, () => {
    const el = sessionsHeadingRef.current ?? headingRef.current;
    el?.focus({ preventScroll: true });
  });
  const startRef = useRef<HTMLButtonElement>(null);
  const memory = useMemory();
  // The "Start session" app shortcut opens /?start=1. A tap is still needed: audio needs a gesture.
  const [startIntent] = useState(() => new URLSearchParams(window.location.search).get("start") === "1");

  useEffect(() => {
    let live = true;
    void controller.settings.get().then((s) => {
      if (!live) return;
      if (s.privacyNoteSeen) rememberNoteSeen();
      setSettings(s);
    });
    return () => {
      live = false;
    };
  }, [controller]);

  useEffect(() => {
    if (config) return;
    let tries = 0;
    const id = window.setInterval(() => {
      const c = controller.getConfig();
      if (c || ++tries > 8) {
        window.clearInterval(id);
        if (c) setConfig(c);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [controller, config]);

  useEffect(() => {
    const target = isHomeSubviewOpen()
      ? sessionsHeadingRef.current
      : startIntent
        ? startRef.current
        : headingRef.current;
    target?.focus({ preventScroll: true });
  }, [startIntent]);

  const level = settings?.level ?? null;
  const pickingLevel = settings !== null && (level === null || editingLevel);

  async function dismissNote() {
    setShellNote(false);
    rememberNoteSeen();
    setSettings((s) => (s ? { ...s, privacyNoteSeen: true } : s));
    await controller.settings.save({ privacyNoteSeen: true });
  }

  async function openSession(session: SessionRecord) {
    const r = await controller.history.getReport(session.id);
    if (r) controller.dispatch({ type: "OPEN_REPORT", report: r });
  }

  // Focus: entering the full list lands on its heading; leaving it lands back on "See all sessions".
  useEffect(() => {
    if (allView && !wasAllView.current) sessionsHeadingRef.current?.focus({ preventScroll: true });
    if (!allView && wasAllView.current) (seeAllRef.current ?? headingRef.current)?.focus({ preventScroll: true });
    wasAllView.current = allView;
  }, [allView]);

  // Deleting the last session while in the full list: nothing left to show, go home.
  useEffect(() => {
    if (allView && sessions && sessions.length === 0) closeHomeSubview();
  }, [allView, sessions]);

  if (pickingLevel) {
    return (
      <main className="screen screen--onboard">
        {showNote && <PrivacyNote onDismiss={dismissNote} />}
        <ClassPicker
          current={level}
          onDone={(saved) => {
            if (saved) setSettings((s) => (s ? { ...s, level: saved } : s));
            setEditingLevel(false);
          }}
        />
      </main>
    );
  }

  const classChip = level && (
    <button type="button" className="btn class-chip" onClick={() => setEditingLevel(true)}>
      <span className="class-chip__face">
        {LEVEL_LABELS[level]}
        <span className="visually-hidden">. Change class</span>
        <IconChevron />
      </span>
    </button>
  );
  const lastSession = sessions && sessions.length > 0 ? sessions[0]! : null;

  const main = allView ? (
    <div className="ws-main">
      <div className="subview-head">
        <button type="button" className="btn btn--quiet" onClick={closeHomeSubview}>
          <IconBack />
          Back
        </button>
      </div>
      <section aria-labelledby="sessions-heading" className="sessions">
        <h1 id="sessions-heading" ref={sessionsHeadingRef} tabIndex={-1}>
          Your sessions
        </h1>
        {sessions && (
          <SessionRows
            sessions={sessions}
            reports={history.reports}
            now={history.now}
            onOpen={(s) => void openSession(s)}
            onDelete={del.request}
            onVisible={history.request}
          />
        )}
      </section>
    </div>
  ) : (
    <div className="ws-main">
      {showNote && <PrivacyNote onDismiss={dismissNote} />}
      {orphan && (
        <section className="card" aria-labelledby="orphan-title">
          <div className="card__head">
            <h2 id="orphan-title">Your last session didn't finish</h2>
          </div>
          <p className="small muted">Started {formatStart(orphan.startedAt)}</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => controller.finishOrphan()}>
              Make its report
            </button>
            <button type="button" className="btn btn--outline" onClick={() => controller.discardOrphan()}>
              Discard
            </button>
          </div>
        </section>
      )}
      <div className="welcome">
        <span className="welcome__icon" aria-hidden="true">
          <IconMic />
        </span>
        <h2 className="welcome__title">Let's start your session</h2>
        <p className="welcome__lede">
          Explain a topic out loud in any mix of Hindi and English. Rewise listens, then shows what you know and
          where the gaps are.
        </p>
        {config?.speech === "mock" && <p className="demo-chip">Demo mode: speech is simulated</p>}
        <p className="welcome__ask">What would you like to do?</p>
        {/* Rendered once IndexedDB answers, below the shell's content, so nothing above it shifts. */}
        {sessions && (
          <Suggestions
            onSample={sessions.length === 0 ? () => controller.openSampleReport() : null}
            onLast={lastSession ? () => void openSession(lastSession) : null}
          />
        )}
      </div>
      {sessions && sessions.length > 0 && (
        <section aria-labelledby="sessions-heading" className="sessions">
          <h2 id="sessions-heading" ref={sessionsHeadingRef} tabIndex={-1}>
            Your sessions
          </h2>
          <SessionRows
            sessions={sessions.slice(0, HOME_ROWS)}
            reports={history.reports}
            now={history.now}
            onOpen={(s) => void openSession(s)}
            onDelete={del.request}
          />
          {sessions.length > HOME_ROWS && (
            <button type="button" className="btn btn--outline btn--block" ref={seeAllRef} onClick={openHomeSubview}>
              See all sessions
            </button>
          )}
        </section>
      )}
      {/* After the first session (or once there are notes), so first launch stays short. */}
      <MemoryCard visible={memory.loaded && ((!!sessions && sessions.length > 0) || memory.notes.length > 0)} />
      <UpdateReady />
    </div>
  );

  return (
    <>
      <Workspace
        className="ws--home"
        brand={
          <span className="brand">
            <LogoMark />
            {allView ? (
              <span className="brand__name">Rewise</span>
            ) : (
              <h1 className="brand__name" ref={headingRef} tabIndex={-1}>
                Rewise
              </h1>
            )}
          </span>
        }
        actions={classChip}
        main={main}
        mainLabel="Session"
        mainIcon={<IconMic />}
        sources={<SourcesPanel mode="home" />}
        studio={<StudioPanel report={null} />}
        dock={allView ? undefined : <StartBar startIntent={startIntent} startRef={startRef} />}
        dockOnAllTabs
        followMaterial="home"
      />
      {del.sheet}
    </>
  );
}

function PrivacyNote({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="card card--note" aria-label="Privacy">
      <p className="small">
        Rewise listens only while a session is running. Your voice goes to a speech service to become text and is not
        kept; transcripts, reports and what Rewise learns about you stay on this phone.
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onDismiss}>
          Got it
        </button>
      </div>
    </section>
  );
}
