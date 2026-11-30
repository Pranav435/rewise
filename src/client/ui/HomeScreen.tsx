import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Settings, SessionRecord } from "@shared/storage";
import { useAccount, useAccountStore } from "../account/store";
import { useMaterialState, useMemory, useOrphan, useSessionController } from "../session/context";
import { Avatar, ProfilePage } from "./account/ProfilePage";
import { SettingsPage } from "./account/SettingsPage";
import { MemoryCard } from "./memory/MemoryCards";
import { MemoryPage } from "./memory/MemoryPage";
import {
  IconBack,
  IconChevron,
  IconMarked,
  IconMic,
  IconMissed,
  IconSettings,
  IconPractice,
  IconSolid,
  IconWrong,
} from "./icons";
import {
  closeHomePage,
  closeHomeSubview,
  currentHomePage,
  homePageArrival,
  isHomeSubviewOpen,
  openHomePage,
  openHomeSubview,
  subscribeHomeSubview,
  type HomePage,
} from "./navigation";
import { SessionRows } from "./history/SessionList";
import { useDeleteSession } from "./history/useDeleteSession";
import { useSessionHistory } from "./history/useSessionHistory";
import { UpdateReady } from "./install/UpdateReady";
import { NotesPanel } from "./workspace/NotesPanel";
import { ToolsPanel } from "./workspace/ToolsPanel";
import { LogoMark, Workspace, useWorkspace } from "./workspace/Workspace";

/**
 * index.html paints a static copy of this screen's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). The flag below lets React's first frame and the shell agree
 * before IndexedDB answers, so nothing shifts when React takes over. Anything that waits on IndexedDB (the class
 * chip, the sample preview, the sessions list) renders where it cannot push the shell's content down.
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

/** The main area back at its top: on wide screens its panel scrolls, on phones the page does. */
function scrollMainToTop(): void {
  const panel = document.querySelector<HTMLElement>(".ws-panel--main");
  if (panel) panel.scrollTop = 0;
  if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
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
  const account = useAccount();
  const accounts = useAccountStore();
  const [value, setValue] = useState<Level | null>(current);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!value) return;
    setSaving(true);
    try {
      await controller.settings.save({ level: value });
      // Signed in: the class is part of the profile, so other devices get it too. Offline, this phone's copy stands.
      if (accounts && account?.mode === "signed-in") await accounts.updateProfile({ level: value }).catch(() => undefined);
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

const STEPS = [
  { Icon: IconMic, title: "Explain out loud", desc: "Phone on the desk, talk the topic through" },
  { Icon: IconPractice, title: "Say “doubt”", desc: "Park a question and keep going" },
  { Icon: IconMarked, title: "Get marked", desc: "See what was solid and what to fix" },
];

/** The three real steps of a session, as one list inside the home card. index.html paints the same list. */
function Steps() {
  return (
    <ol className="how" aria-label="How a session works">
      {STEPS.map(({ Icon, title, desc }) => (
        <li key={title} className="how__step">
          <span className="how__icon" aria-hidden="true">
            <Icon />
          </span>
          <span className="how__text">
            <span className="how__title">{title}</span>
            <span className="how__desc">{desc}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Before any session: a small live preview of the bundled sample report. */
function SamplePreview({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="preview-card" aria-label="See a sample report" onClick={onOpen}>
      <span className="preview-card__kicker">Sample report</span>
      <span className="preview-card__title">Photosynthesis</span>
      <span className="preview-card__band band--1">
        <span className="band-pill">Getting there</span>
        <span className="bar">
          <span className="bar__fill preview-card__fill" />
        </span>
      </span>
      <span className="preview-card__marks">
        <span className="preview-mark preview-mark--solid">
          <IconSolid />
          Glucose from carbon dioxide and water
        </span>
        <span className="preview-mark preview-mark--missed">
          <IconMissed />
          What chlorophyll does
        </span>
        <span className="preview-mark preview-mark--wrong">
          <IconWrong />
          Where the oxygen leaves the plant
        </span>
      </span>
      <span className="preview-card__cta">See a sample report</span>
    </button>
  );
}

/** The Start bar docked under the main area (on phones, above the tab bar on every tab). */
function StartBar({
  startIntent,
  startRef,
}: {
  startIntent: boolean;
  startRef: React.RefObject<HTMLButtonElement | null>;
}) {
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
        <button type="button" className="start-bar__note" onClick={() => ws.show("notes")}>
          1 note attached
        </button>
      )}
      <button
        type="button"
        className="btn btn--primary btn--brand start-btn"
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
  const page = useSyncExternalStore(subscribeHomeSubview, currentHomePage, () => null);
  const allView = page === "sessions";
  const wasPage = useRef<HomePage | null>(page);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const account = useAccount();
  const accounts = useAccountStore();
  const session = account?.mode === "signed-in" ? account.session : null;
  const guest = account?.mode === "guest";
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
      : currentHomePage()
        ? pageHeadingRef.current
      : startIntent
        ? startRef.current
        : headingRef.current;
    // Arriving straight on a page (from the report's "See everything Rewise knows"): it starts at its top.
    if (currentHomePage()) scrollMainToTop();
    target?.focus({ preventScroll: true });
  }, [startIntent]);

  const kept: Kept = session ? "account" : guest ? "nothing" : "phone";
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

  // Focus: opening a page lands on its heading. Back lands on the control that opened the page just left (each
  // carries data-opens), on home or in the page it was opened from; failing that, on the heading.
  useEffect(() => {
    const was = wasPage.current;
    wasPage.current = page;
    if (page === was) return;
    const back = page === null || homePageArrival() === "back";
    const scope = page ? pageHeadingRef.current?.closest(".settings-page") : document;
    const opener = back && was ? scope?.querySelector<HTMLElement>(`[data-opens="${was}"]`) : null;
    // A page starts at its top; coming back, the opener is brought into view (clear of the Start bar).
    if (opener?.closest(".ws-panel--main")) opener.scrollIntoView?.({ block: "center" });
    else scrollMainToTop();
    const heading = page === "sessions" ? sessionsHeadingRef : page ? pageHeadingRef : headingRef;
    (opener ?? heading.current)?.focus({ preventScroll: true });
  }, [page]);

  // The profile is for an account, and memory for anyone Rewise may remember; a guest (or someone signed out
  // elsewhere) has nothing to show there.
  useEffect(() => {
    if ((page === "profile" && !session) || (page === "memory" && guest)) closeHomePage();
  }, [page, session, guest]);

  // Deleting the last session while in the full list: nothing left to show, go home.
  useEffect(() => {
    if (allView && sessions && sessions.length === 0) closeHomeSubview();
  }, [allView, sessions]);

  if (pickingLevel) {
    return (
      <main className="screen screen--onboard">
        {showNote && <PrivacyNote onDismiss={dismissNote} kept={kept} />}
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

  // Accounts wired (the app, not component tests): Settings and the profile or Sign in sit in the top bar, and
  // the theme moves into Settings so the bar fits a phone.
  const accountActions = account && (
    <>
      {session ? (
        <button
          type="button"
          className="btn btn--icon avatar-btn"
          data-opens="profile"
          aria-label="Your profile"
          onClick={() => openHomePage("profile")}
        >
          <Avatar user={session.user} size="sm" />
        </button>
      ) : (
        <button type="button" className="btn btn--quiet topbar-signin" onClick={() => accounts?.leaveGuest()}>
          Sign in
        </button>
      )}
      <button
        type="button"
        className="btn btn--icon"
        data-opens="settings"
        aria-label="Settings"
        onClick={() => openHomePage("settings")}
      >
        <IconSettings />
      </button>
    </>
  );

  const main = page === "settings" ? (
    <SettingsPage headingRef={pageHeadingRef} />
  ) : page === "profile" && session ? (
    <ProfilePage session={session} headingRef={pageHeadingRef} />
  ) : page === "memory" && !guest ? (
    <MemoryPage headingRef={pageHeadingRef} />
  ) : allView ? (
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
      {showNote && <PrivacyNote onDismiss={dismissNote} kept={kept} />}
      {guest && <GuestCard onSignIn={() => accounts?.leaveGuest()} />}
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
      <section className="hero-card" aria-labelledby="hero-h">
        <h2 id="hero-h" className="hero-card__title">
          What are you explaining today?
        </h2>
        <p className="hero-card__lede">
          Speak in English, Hindi, Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada, mixed however you talk. Rewise listens, then marks what you know and where the gaps are.
        </p>
        <Steps />
        {/* Last in the card, so its late arrival pushes nothing above it. */}
        {config?.speech === "mock" && <p className="demo-chip">Demo mode: speech is simulated</p>}
        {config?.speech === "live" && config.analysis === "mock" && (
          <p className="demo-chip">Demo mode: reports are examples</p>
        )}
      </section>
      {/* Rendered once IndexedDB answers, below the shell's content, so nothing above it shifts. */}
      {sessions && sessions.length === 0 && <SamplePreview onOpen={() => controller.openSampleReport()} />}
      {/* After the first session (or once there are notes), so first launch stays short. Never for a guest:
          Rewise remembers nothing without an account. */}
      <MemoryCard visible={!guest && memory.loaded && ((!!sessions && sessions.length > 0) || memory.items.length > 0)} />
      <UpdateReady />
    </div>
  );

  const recents =
    !page && sessions && sessions.length > 0 ? (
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
          <button type="button" className="btn btn--outline btn--block" data-opens="sessions" onClick={openHomeSubview}>
            See all sessions
          </button>
        )}
      </section>
    ) : undefined;

  return (
    <>
      <Workspace
        className="ws--home"
        brand={
          <span className="brand">
            <LogoMark />
            {page ? (
              <span className="brand__name">Rewise</span>
            ) : (
              <h1 className="brand__name" ref={headingRef} tabIndex={-1}>
                Rewise
              </h1>
            )}
          </span>
        }
        actions={
          <>
            {classChip}
            {accountActions}
          </>
        }
        themeButton={!account}
        main={main}
        mainLabel="Session"
        mainIcon={<IconMic />}
        notes={<NotesPanel mode="home" />}
        tools={<ToolsPanel report={null} />}
        recents={recents}
        dock={page ? undefined : <StartBar startIntent={startIntent} startRef={startRef} />}
        dockOnAllTabs
        followMaterial="home"
      />
      {del.sheet}
    </>
  );
}

/** Where a session's results are kept: this phone (no accounts wired), the student's account, or nowhere (guest). */
type Kept = "phone" | "account" | "nothing";
const KEPT_TEXT: Record<Kept, string> = {
  phone: "transcripts, reports and what Rewise learns about you stay on this phone.",
  account: "transcripts stay on this phone; your reports and what Rewise learns about you are saved to your account.",
  nothing: "without an account nothing is kept after you close Rewise.",
};

function PrivacyNote({ onDismiss, kept }: { onDismiss: () => void; kept: Kept }) {
  return (
    <section className="card card--note" aria-label="Privacy">
      <p className="small">
        Rewise listens only while a session is running. Your voice goes to a speech service to become text and is not
        kept; {KEPT_TEXT[kept]}
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onDismiss}>
          Got it
        </button>
      </div>
    </section>
  );
}

/** Without an account: one line on what that means, and the way back to signing in. */
function GuestCard({ onSignIn }: { onSignIn: () => void }) {
  return (
    <section className="card guest-card" aria-labelledby="guest-card-h">
      <h2 id="guest-card-h">You're not signed in</h2>
      <p className="small muted">Your reports won't be saved. Sign in to keep them and pick up on any device.</p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onSignIn}>
          Sign in or create an account
        </button>
      </div>
    </section>
  );
}
