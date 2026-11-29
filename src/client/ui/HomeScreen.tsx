import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Settings, SessionRecord } from "@shared/storage";
import { useMaterialState, useOrphan, useSessionController } from "../session/context";
import { LinkField } from "./LinkField";
import {
  IconBack,
  IconChevron,
  IconLink,
  IconMic,
  IconMissed,
  IconPaperclip,
  IconSolid,
  IconWrong,
  PenUnderline,
} from "./icons";
import { closeHomeSubview, isHomeSubviewOpen, openHomeSubview, subscribeHomeSubview } from "./navigation";
import { SessionRows } from "./history/SessionList";
import { useDeleteSession } from "./history/useDeleteSession";
import { useSessionHistory } from "./history/useSessionHistory";
import { UpdateReady } from "./install/UpdateReady";

/**
 * index.html paints a static copy of this screen's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). The flag below lets React's first frame and the shell agree
 * before IndexedDB answers, so nothing shifts when React takes over. Anything that waits on IndexedDB (the class
 * chip, the first-run card, the session list) renders where it cannot push the shell's content down.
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
        <div className="stack">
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
      <p className="status-line" aria-busy="true">
        <span className="spinner" aria-hidden="true" />
        Reading {material.fileName}…
      </p>
    );
  }
  if (material.status === "ready") {
    const isLink = material.digest.kind === "link";
    const name = material.digest.kind === "link" ? material.digest.title : material.digest.fileName;
    return (
      <>
        <div className="attached">
          <span className="attached__icon" aria-hidden="true">
            {isLink ? <IconLink /> : <IconPaperclip />}
          </span>
          <span className="attached__text">
            <span className="small muted">{isLink ? "From a link" : "Notes attached"}</span>
            <span className="card__title" title={name}>
              {name}
            </span>
          </span>
        </div>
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
      </>
    );
  }
  // A failed link is told apart by its label (links are labelled by their address, files by their name).
  const failedLink = material.status === "error" && /^https?:\/\//i.test(material.fileName);
  return (
    <>
      {material.status === "error" && (
        <p className="notice">
          Couldn't use {material.fileName}. {material.message}
        </p>
      )}
      {picker(material.status === "error" && !failedLink ? "Try another file" : "Add a photo or PDF")}
      <LinkField retry={failedLink} />
    </>
  );
}

/** First run: the three real steps of a session, then a live preview of the bundled sample report. */
function FirstRun({ onSample }: { onSample: () => void }) {
  return (
    <section className="card home-side" aria-labelledby="howto-h">
      <div className="card__head">
        <h2 id="howto-h">How a session works</h2>
      </div>
      {/* role="list" restores list semantics that Safari drops when list-style is none (numbers are drawn in CSS). */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ol className="howto" role="list">
        <li>
          <span>
            <strong>Put your phone on the desk</strong> and explain a topic in any mix of Hindi and English.
          </span>
        </li>
        <li>
          <span>
            Say <strong>“doubt”</strong> to park a question. Your report answers it.
          </span>
        </li>
        <li>
          <span>
            <strong>Tap Stop</strong> to see what was solid, what you missed and what to fix.
          </span>
        </li>
      </ol>
      <button type="button" className="preview" aria-label="See a sample report" onClick={onSample}>
        <span className="preview__topic">Photosynthesis</span>
        <span className="preview__meter" aria-hidden="true">
          <span className="preview__band">Getting there</span>
          <span className="bar">
            <span className="bar__fill" />
          </span>
        </span>
        <span className="preview__marks" aria-hidden="true">
          <span className="preview__mark preview__mark--solid">
            <IconSolid />
            Glucose from carbon dioxide and water
          </span>
          <span className="preview__mark preview__mark--missed">
            <IconMissed />
            What chlorophyll does
          </span>
          <span className="preview__mark preview__mark--wrong">
            <IconWrong />
            Where the oxygen leaves the plant
          </span>
        </span>
        <span className="preview__cta">See a sample report</span>
      </button>
    </section>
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
    <main className="screen screen--home">
      <div className="screen__body">
        {showNote && <PrivacyNote onDismiss={dismissNote} />}
        <div className="stack">
          <header className="topbar">
            <h1 className="wordmark" ref={headingRef} tabIndex={-1}>
              Rewise
            </h1>
            {level && (
              <button type="button" className="btn class-chip" onClick={() => setEditingLevel(true)}>
                <span className="class-chip__face">
                  {LEVEL_LABELS[level]}
                  <span className="visually-hidden">. Change class</span>
                  <IconChevron />
                </span>
              </button>
            )}
          </header>
          <div className="hero">
            <p className="hero__title">
              Study{" "}
              <span className="hero__mark">
                out loud
                <PenUnderline />
              </span>
            </p>
            <p className="lede">Rewise listens, then shows what you know and where the gaps are.</p>
          </div>
        </div>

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

        <section className="card home-notes" aria-labelledby="notes-h">
          <div className="card__head">
            <h2 id="notes-h">Your notes</h2>
            <span className="small muted">Optional</span>
          </div>
          <p className="small muted">Rewise checks what you say against them.</p>
          <MaterialControl />
        </section>

        {sessions && sessions.length === 0 && <FirstRun onSample={() => controller.openSampleReport()} />}
        {sessions && sessions.length > 0 && (
          <section aria-labelledby="sessions-heading" className="sessions home-side">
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
          <IconMic width={24} height={24} />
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
