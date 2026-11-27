import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Settings, SessionRecord } from "@shared/storage";
import { useMaterialState, useOrphan, useSessionController } from "../session/context";
import { LinkField } from "./LinkField";
import { IconMic, IconPaperclip, IconChevron } from "./icons";
import { closeHomeSubview, isHomeSubviewOpen, openHomeSubview, subscribeHomeSubview } from "./navigation";
import { SessionRows } from "./history/SessionList";
import { useDeleteSession } from "./history/useDeleteSession";
import { useSessionHistory } from "./history/useSessionHistory";
import { UpdateReady } from "./install/UpdateReady";

/**
 * index.html paints a static copy of this screen's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). The flag below lets React's first frame and the shell agree
 * before IndexedDB answers, so nothing shifts when React takes over.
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
        <h1 className="picker-title">Which class are you in?</h1>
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

function MaterialControl() {
  const controller = useSessionController();
  const material = useMaterialState();
  const inputRef = useRef<HTMLInputElement>(null);

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void controller.attachMaterial(file);
  }

  const picker = (label: string) => (
    <label className="file-pick">
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept="image/*,application/pdf"
        onChange={onChange}
      />
      <span className="btn btn--outline">
        <IconPaperclip />
        {label}
      </span>
    </label>
  );

  if (material.status === "uploading") {
    return (
      <p className="card small" aria-busy="true">
        Reading {material.fileName}…
      </p>
    );
  }
  if (material.status === "ready") {
    return (
      <div className="card">
        <p className="small muted">{material.digest.kind === "link" ? "From a link" : "Notes attached"}</p>
        <p className="card__title" title={material.digest.kind === "link" ? material.digest.title : material.digest.fileName}>
          {material.digest.kind === "link" ? material.digest.title : material.digest.fileName}
        </p>
        <div className="row">
          <button
            type="button"
            className="btn btn--outline"
            onClick={() => {
              controller.clearMaterial();
              window.setTimeout(() => inputRef.current?.focus(), 0);
            }}
          >
            Remove
          </button>
        </div>
      </div>
    );
  }
  // A failed link is told apart by its label (links are labelled by their address, files by their name).
  const failedLink = material.status === "error" && /^https?:\/\//i.test(material.fileName);
  return (
    <div className="stack">
      {material.status === "error" && (
        <p className="notice">
          Couldn't use {material.fileName}. {material.message}
        </p>
      )}
      {picker(material.status === "error" && !failedLink ? "Try another file" : "Add notes (photo or PDF)")}
      <LinkField retry={failedLink} />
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

  if (allView && !pickingLevel) {
    return (
      <main className="screen">
        <div className="screen__body">
          <div className="subview-head">
            <button type="button" className="btn btn--quiet" onClick={closeHomeSubview}>
              <span className="back-icon" aria-hidden="true">
                <IconChevron />
              </span>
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
        {del.sheet}
      </main>
    );
  }

  if (pickingLevel) {
    return (
      <main className="screen">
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

  return (
    <main className="screen">
      <div className="screen__body">
        {showNote && <PrivacyNote onDismiss={dismissNote} />}
        <div className="hero">
          <h1 className="brand" ref={headingRef} tabIndex={-1}>
            Rewise
          </h1>
          <p className="lede">Study out loud. Rewise listens.</p>
          {!settings && !showNote && (
            // Reserves the class line's height until IndexedDB answers (mirrors the shell's .shell-class).
            <p className="small muted row" aria-hidden="true" style={{ visibility: "hidden" }}>
              <span>Class 10</span>
              <span>·</span>
              <span className="btn btn--quiet">Change</span>
            </p>
          )}
          {level && (
            <p className="small muted row">
              <span>{LEVEL_LABELS[level]}</span>
              <span aria-hidden="true">·</span>
              <button type="button" className="btn btn--quiet" onClick={() => setEditingLevel(true)}>
                Change<span className="visually-hidden"> class</span>
              </button>
            </p>
          )}
        </div>

        {orphan && (
          <section className="card" aria-labelledby="orphan-title">
            <h2 id="orphan-title" className="card__title" style={{ fontSize: "var(--text-base)" }}>
              Your last session didn't finish
            </h2>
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

        <MaterialControl />

        {sessions && sessions.length === 0 && (
          <button type="button" className="btn btn--quiet" onClick={() => controller.openSampleReport()}>
            See a sample report
          </button>
        )}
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
        {config?.speech === "mock" && <p className="small muted">Demo mode: speech is simulated</p>}
        <UpdateReady />
      </div>

      <div className="screen__actions">
        {startIntent && (
          <p id="start-hint" className="small muted">
            Tap Start when you're ready
          </p>
        )}
        <button
          type="button"
          className="btn btn--primary"
          ref={startRef}
          aria-describedby={startIntent ? "start-hint" : undefined}
          onClick={() => controller.start()}
        >
          <IconMic />
          Start session
        </button>
      </div>
      {del.sheet}
    </main>
  );
}

function PrivacyNote({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="card" aria-label="Privacy">
      <p className="small">
        Rewise listens only while a session is running. Your voice goes to a speech service to become text and is not
        kept; transcripts and reports stay on this phone.
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onDismiss}>
          Got it
        </button>
      </div>
    </section>
  );
}
