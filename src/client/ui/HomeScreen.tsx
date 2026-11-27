import { useEffect, useRef, useState } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Report } from "@shared/report";
import type { Settings } from "@shared/storage";
import { useMaterialState, useOrphan, useSessionController } from "../session/context";
import { IconMic, IconPaperclip, IconChevron } from "./icons";
import { announce } from "./announce";
import { UpdateReady } from "./install/UpdateReady";

/**
 * index.html paints a static copy of this screen's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). The flag below lets React's first frame and the shell agree
 * before IndexedDB answers, so nothing shifts when React takes over.
 */
const NOTE_SEEN_KEY = "rewise:privacy-note-seen";
function rememberNoteSeen(): void {
  try {
    localStorage.setItem(NOTE_SEEN_KEY, "1");
  } catch {
    /* storage unavailable */
  }
}

function formatStart(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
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
  const prev = useRef(material.status);

  useEffect(() => {
    if (prev.current !== material.status) {
      if (material.status === "ready") announce("Notes ready.");
      if (material.status === "error") announce("Rewise couldn't use that file.");
      prev.current = material.status;
    }
  }, [material.status]);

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
        <p className="small muted">Notes attached</p>
        <p className="card__title">{material.digest.fileName}</p>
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
  return (
    <div className="stack">
      {material.status === "error" && (
        <p className="notice">
          Couldn't use {material.fileName}. {material.message}
        </p>
      )}
      {picker(material.status === "error" ? "Try another file" : "Add notes (photo or PDF)")}
    </div>
  );
}

export default function HomeScreen() {
  const controller = useSessionController();
  const orphan = useOrphan();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [latest, setLatest] = useState<Report | null | undefined>(undefined);
  const [config, setConfig] = useState<ConfigResponse | null>(() => controller.getConfig());
  const [editingLevel, setEditingLevel] = useState(false);
  // True only when the static shell showed its privacy note; false in tests and after React has taken over.
  const [shellNote, setShellNote] = useState(() => document.getElementById("shell-note") !== null);
  const showNote = settings ? !settings.privacyNoteSeen : shellNote;
  const headingRef = useRef<HTMLHeadingElement>(null);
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
    void controller.history.getLatestReport().then((r) => live && setLatest(r));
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
    (startIntent ? startRef.current : headingRef.current)?.focus({ preventScroll: true });
  }, [startIntent]);

  const level = settings?.level ?? null;
  const pickingLevel = settings !== null && (level === null || editingLevel);

  async function dismissNote() {
    setShellNote(false);
    rememberNoteSeen();
    setSettings((s) => (s ? { ...s, privacyNoteSeen: true } : s));
    await controller.settings.save({ privacyNoteSeen: true });
  }

  async function openLatest() {
    const r = await controller.history.getLatestReport();
    if (r) controller.dispatch({ type: "OPEN_REPORT", report: r });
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

        {latest === null && (
          <button type="button" className="btn btn--quiet" onClick={() => controller.openSampleReport()}>
            See a sample report
          </button>
        )}
        {latest && (
          <button type="button" className="card card--link" onClick={() => void openLatest()}>
            <span className="row row--between">
              <span>
                <span className="small muted">Last report</span>
                <br />
                <span className="card__title">{latest.topics[0]?.title ?? "Your last session"}</span>
              </span>
              <IconChevron />
            </span>
          </button>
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
    </main>
  );
}

function PrivacyNote({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="card" aria-label="Privacy">
      <p className="small">
        Rewise listens only while a session is running. Your voice goes to a speech service to become text and is
        not kept; transcripts and reports stay on this phone.
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onDismiss}>
          Got it
        </button>
      </div>
    </section>
  );
}
