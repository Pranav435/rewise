import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConfigResponse } from "@shared/api";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { Settings } from "@shared/storage";
import { useAccount, useAccountStore } from "../account/store";
import { useMaterialState, useOrphan, useSessionController, useSessionState } from "../session/context";
import { attachedMaterial } from "@shared/controller";
import { materialParts } from "@shared/material";
import { ProfilePage } from "./account/ProfilePage";
import { SettingsPage } from "./account/SettingsPage";
import { AudioCheckSheet } from "./AudioCheck";
import { MemoryPage } from "./memory/MemoryPage";
import { IconChevron, IconMarked, IconMic, IconPractice } from "./icons";
import {
  closeHomePage,
  closeNewSession,
  currentHomePage,
  currentHomeView,
  homePageArrival,
  openHomePage,
  openNewSession,
  subscribeHomeSubview,
  type HomePage,
  type HomeView,
} from "./navigation";
import { LibraryPage } from "./library/LibraryPage";
import { PageShell } from "./PageShell";
import { AccountActions, BackButton, TopBar } from "./TopBar";
import { NotesPanel } from "./workspace/NotesPanel";
import { ToolsPanel } from "./workspace/ToolsPanel";
import { Workspace, useWorkspace } from "./workspace/Workspace";

/**
 * Home: where the app opens. Three places, one at a time (src/client/ui/navigation.ts):
 *  - the student's sessions (the library: LibraryPage), where the app opens;
 *  - a new session being set up (the workspace: Start, notes, study tools), opened with New session;
 *  - an account page over either (profile, settings, what Rewise knows, the class picker).
 * App also draws an account page here over a report or the microphone screen, when its top bar opened one.
 * index.html paints a static copy of the sessions page's first frame (#shell-note is its privacy note, hidden by an
 * inline script once the student has dismissed it). Anything that waits on IndexedDB renders where it cannot push the
 * shell's content down.
 */
const NOTE_SEEN_KEY = "rewise:privacy-note-seen";
function rememberNoteSeen(): void {
  try {
    localStorage.setItem(NOTE_SEEN_KEY, "1");
  } catch {
    /* storage unavailable */
  }
}

/** The "Start session" app shortcut opens /?start=1: home opens on a new session. A tap is still needed for audio. */
export function readStartIntent(): boolean {
  return new URLSearchParams(window.location.search).get("start") === "1";
}

/** The main area back at its top: on wide screens the workspace panel scrolls, elsewhere the page does. */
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

function ClassPicker({
  current,
  onDone,
  headingRef,
}: {
  current: Level | null;
  onDone: (saved: Level) => void;
  /** As a page (changing class), its heading takes focus. */
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
}) {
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
          <h1 ref={headingRef} tabIndex={-1} className="picker-title">
            Which class are you in?
          </h1>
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
      </div>
    </>
  );
}

const STEPS = [
  { Icon: IconMic, title: "Explain out loud", desc: "Phone on the desk, talk the topic through" },
  { Icon: IconPractice, title: "Park your questions", desc: "Say what you don't get, or say “doubt”, and keep going" },
  { Icon: IconMarked, title: "Get marked", desc: "See what was solid and what to fix" },
];

/** The three real steps of a session, as one list inside the new session's card. */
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

/** The Start bar docked under the main area (on phones, above the tab bar on every tab). */
function StartBar({
  startIntent,
  startRef,
}: {
  startIntent: boolean;
  startRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const controller = useSessionController();
  const notes = materialParts(attachedMaterial(useMaterialState())).length;
  const ws = useWorkspace();
  return (
    <div className="start-bar">
      {startIntent && (
        <p id="start-hint" className="small muted">
          Tap Start when you're ready
        </p>
      )}
      {notes > 0 && (
        <button type="button" className="start-bar__note" onClick={() => ws.show("notes")}>
          {notes} {notes === 1 ? "note" : "notes"} attached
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

/** The new session's corner: a microphone check before Start, for anyone who wants one. */
function MicCheckButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn--quiet hero-card__check" onClick={() => setOpen(true)}>
        <IconMic />
        Check mic
      </button>
      {open && <AudioCheckSheet mode="mic" onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * A session Rewise ended because it couldn't hear the student, with too little heard for a report: nothing was
 * saved. Said once on screen (the announcement was made as it ended), until the student dismisses it or starts again.
 */
function EndedNote() {
  const controller = useSessionController();
  const { endedBy, status } = useSessionState();
  const [checking, setChecking] = useState(false);
  if (endedBy !== "inaudible" || status !== "idle") return null;
  return (
    <section className="card ended-note" aria-labelledby="ended-note-h">
      <h2 id="ended-note-h">Your session ended</h2>
      <p className="small muted">
        Rewise couldn't hear you for a while, so it stopped listening. Too little was heard for a report, so nothing was
        saved.
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={() => setChecking(true)}>
          Check my microphone
        </button>
        <button type="button" className="btn btn--quiet" onClick={() => controller.dispatch({ type: "DISMISS_ENDED" })}>
          Got it
        </button>
      </div>
      {checking && <AudioCheckSheet mode="mic" onClose={() => setChecking(false)} />}
    </section>
  );
}

type Place = HomeView | HomePage;

export default function HomeScreen() {
  const controller = useSessionController();
  const orphan = useOrphan();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [config, setConfig] = useState<ConfigResponse | null>(() => controller.getConfig());
  // True only when the static shell showed its privacy note; false in tests and after React has taken over.
  // The shell's note exists in the DOM even for returning users (index.html hides it with .note-seen), so
  // existence alone would make React render the note and then remove it: a layout shift (CLS 0.144).
  const [shellNote, setShellNote] = useState(
    () => document.getElementById("shell-note") !== null && !document.documentElement.classList.contains("note-seen"),
  );
  const showNote = settings ? !settings.privacyNoteSeen : shellNote;
  /** The current place's h1: the sessions heading, the new session's question, or a page's title. */
  const headingRef = useRef<HTMLHeadingElement>(null);
  const page = useSyncExternalStore(subscribeHomeSubview, currentHomePage, () => null);
  const view = useSyncExternalStore(subscribeHomeSubview, currentHomeView, () => "library" as const);
  const place: Place = page ?? view;
  const wasPlace = useRef<Place>(place);
  const account = useAccount();
  const accounts = useAccountStore();
  const session = account?.mode === "signed-in" ? account.session : null;
  const guest = account?.mode === "guest";
  const startRef = useRef<HTMLButtonElement>(null);
  const [startIntent] = useState(readStartIntent);

  // Read again on every page change: the class may have been changed in Settings or the profile.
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
  }, [controller, page]);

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

  // On arrival: Start when the shortcut asked for it, else the heading of wherever home opened.
  useEffect(() => {
    const target = startIntent && !currentHomePage() && currentHomeView() === "new" ? startRef.current : headingRef.current;
    // Arriving straight on a page (from the report's "See everything Rewise knows"): it starts at its top.
    if (currentHomePage()) scrollMainToTop();
    target?.focus({ preventScroll: true });
  }, [startIntent]);

  // Focus: opening a page or view lands on its heading. Back lands on the control that opened the one just left (each
  // carries data-opens), in the page it was opened from or on the view; failing that, on the heading.
  useEffect(() => {
    const was = wasPlace.current;
    wasPlace.current = place;
    if (place === was) return;
    const back = homePageArrival() === "back";
    const scope = page ? (headingRef.current?.closest(".settings-page") ?? document) : document;
    const opener = back ? scope.querySelector<HTMLElement>(`[data-opens="${was}"]`) : null;
    // A place starts at its top; coming back, the opener is brought into view (clear of the Start bar).
    if (opener && !opener.closest(".ws-top, .page-top")) opener.scrollIntoView?.({ block: "center" });
    else scrollMainToTop();
    (opener ?? headingRef.current)?.focus({ preventScroll: true });
  }, [place, page]);

  // The profile is for an account, and memory for anyone Rewise may remember; a guest (or someone signed out
  // elsewhere) has nothing to show there.
  useEffect(() => {
    if ((page === "profile" && !session) || (page === "memory" && guest)) closeHomePage();
  }, [page, session, guest]);

  const kept: Kept = session ? "account" : guest ? "nothing" : "phone";
  const level = settings?.level ?? null;
  // First launch: the class comes before anything else, though the top bar's pages can be opened over it.
  const pickingLevel = settings !== null && level === null && page === null;

  function saved(next: Level) {
    setSettings((s) => (s ? { ...s, level: next } : s));
  }

  async function dismissNote() {
    setShellNote(false);
    rememberNoteSeen();
    setSettings((s) => (s ? { ...s, privacyNoteSeen: true } : s));
    await controller.settings.save({ privacyNoteSeen: true });
  }

  if (pickingLevel) {
    return (
      <div className="page">
        <TopBar />
        <main className="screen screen--onboard">
          {showNote && <PrivacyNote onDismiss={dismissNote} kept={kept} />}
          <ClassPicker current={null} onDone={saved} />
        </main>
      </div>
    );
  }

  if (page === "class") {
    return (
      <div className="page">
        <TopBar onBack={closeHomePage} />
        <main className="screen screen--onboard">
          {/* Keyed so the saved class is chosen once settings have loaded. */}
          <ClassPicker
            key={level ?? "none"}
            current={level}
            headingRef={headingRef}
            onDone={(next) => {
              saved(next);
              closeHomePage();
            }}
          />
        </main>
      </div>
    );
  }

  const accountPage =
    page === "settings" ? (
      <SettingsPage headingRef={headingRef} />
    ) : page === "profile" && session ? (
      <ProfilePage session={session} headingRef={headingRef} />
    ) : page === "memory" && !guest ? (
      <MemoryPage headingRef={headingRef} />
    ) : null;

  if (accountPage) {
    return <PageShell onBack={closeHomePage}>{accountPage}</PageShell>;
  }

  if (view === "new") {
    const classChip = level && (
      <button type="button" className="btn class-chip" data-opens="class" onClick={() => openHomePage("class")}>
        <span className="class-chip__face">
          {LEVEL_LABELS[level]}
          <span className="visually-hidden">. Change class</span>
          <IconChevron />
        </span>
      </button>
    );
    return (
      <Workspace
        className="ws--home"
        brand={<BackButton text="Sessions" label="Back to your sessions" onClick={closeNewSession} />}
        actions={
          <>
            {classChip}
            <AccountActions />
          </>
        }
        main={
          <div className="ws-main">
            <EndedNote />
            <section className="hero-card" aria-labelledby="hero-h">
              <div className="hero-card__head">
                <h1 id="hero-h" ref={headingRef} tabIndex={-1} className="hero-card__title">
                  What are you explaining today?
                </h1>
                <MicCheckButton />
              </div>
              <p className="hero-card__lede">
                Speak in English, Hindi, Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada, mixed however you talk.
                Rewise listens, then marks what you know and where the gaps are.
              </p>
              <Steps />
              {/* Last in the card, so its late arrival pushes nothing above it. */}
              {config?.speech === "mock" && <p className="demo-chip">Demo mode: speech is simulated</p>}
              {config?.speech === "live" && config.analysis === "mock" && (
                <p className="demo-chip">Demo mode: reports are examples</p>
              )}
            </section>
          </div>
        }
        mainLabel="Session"
        mainIcon={<IconMic />}
        notes={<NotesPanel mode="home" />}
        tools={<ToolsPanel report={null} />}
        dock={<StartBar startIntent={startIntent} startRef={startRef} />}
        dockOnAllTabs
        followMaterial="home"
      />
    );
  }

  const notices = (
    <>
      <EndedNote />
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
    </>
  );

  return (
    <PageShell wide>
      <LibraryPage headingRef={headingRef} notices={notices} organise={!guest} guest={guest} onNew={openNewSession} />
    </PageShell>
  );
}

/** Where a session's results are kept: this phone (no accounts wired), the student's account, or nowhere (guest). */
type Kept = "phone" | "account" | "nothing";
const KEPT_TEXT: Record<Kept, string> = {
  phone: "the transcript is kept only on this phone, with your reports and what Rewise learns about you.",
  account: "the transcript is kept only on this phone; your reports and what Rewise learns about you are saved to your account.",
  nothing: "without an account nothing is kept: it's cleared the next time you open Rewise.",
};

function PrivacyNote({ onDismiss, kept }: { onDismiss: () => void; kept: Kept }) {
  return (
    <section className="card card--note" aria-label="Privacy">
      <p className="small">
        Rewise listens only while a session is running. Your voice goes to a speech service to become text and is not
        kept. Your words go to Rewise's AI to be checked, and {KEPT_TEXT[kept]}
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
