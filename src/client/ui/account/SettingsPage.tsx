import { useEffect, useState, type RefObject } from "react";
import { BOARD_LABELS, SPEAKING_LANGUAGES } from "@shared/account";
import { LEVEL_LABELS } from "@shared/level";
import type { Settings } from "@shared/storage";
import { useAccount, useAccountStore } from "../../account/store";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";
import { AudioCheckSheet } from "../AudioCheck";
import { IconChevron, IconMic } from "../icons";
import { MemorySummaryCard } from "../memory/MemoryCards";
import { openHomePage } from "../navigation";
import { ThemeOptions } from "../ThemeButton";
import { Avatar } from "./ProfilePage";
import { StudyFields, SyllabusStatus, type StudyValues } from "./StudyFields";

/** Without an account: class, board and language live on this phone, saved as they change. */
function GuestStudy() {
  const controller = useSessionController();
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    let live = true;
    void controller.settings.get().then((s) => live && setSettings(s));
    return () => {
      live = false;
    };
  }, [controller]);
  if (!settings) return <div className="skel skel--bar" aria-hidden="true" />;

  async function change(next: StudyValues) {
    setSettings((s) => (s ? { ...s, ...next, level: next.level ?? s.level } : s));
    try {
      await controller.settings.save({ ...(next.level ? { level: next.level } : {}), board: next.board, speakingLanguages: next.speakingLanguages });
    } catch {
      announce("Rewise couldn't save that. Try again.");
    }
  }

  return (
    <>
      <StudyFields value={{ level: settings.level, board: settings.board, speakingLanguages: settings.speakingLanguages }} onChange={(v) => void change(v)} />
      <SyllabusStatus board={settings.board} level={settings.level} />
    </>
  );
}

/** The sound check: whether Rewise can hear the student and they can hear it, and what the room is like. */
function SoundCheck() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card settings-card" aria-labelledby="set-sound-h">
      <div className="settings-line">
        <div className="settings-line__text">
          <h2 id="set-sound-h">Sound check</h2>
          <p className="small muted">Test your microphone and speaker, and find out if the room is too noisy or echoey.</p>
        </div>
        <button type="button" className="btn btn--outline btn--compact" onClick={() => setOpen(true)}>
          <IconMic />
          Test microphone and speaker
        </button>
      </div>
      {open && <AudioCheckSheet mode="full" onClose={() => setOpen(false)} />}
    </section>
  );
}

/** Settings: account, study details, sound, appearance, memory and privacy. One short card each. */
export function SettingsPage({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const account = useAccount();
  const store = useAccountStore();
  const session = account?.mode === "signed-in" ? account.session : null;
  const profile = session?.profile;
  const toProfile = () => openHomePage("profile", { returnHere: true });

  return (
    <div className="ws-main settings-page">
      <h1 ref={headingRef} tabIndex={-1} className="settings-page__title">
        Settings
      </h1>

      <section className="card settings-card" aria-labelledby="set-account-h">
        <div className="settings-card__head">
          <h2 id="set-account-h">Account</h2>
          {session && (
            <button type="button" className="btn btn--quiet settings-card__action" data-opens="profile" onClick={toProfile}>
              Your profile
              <IconChevron />
            </button>
          )}
        </div>
        {session ? (
          <div className="profile-head profile-head--compact">
            <Avatar user={session.user} size="sm" />
            <div className="profile-head__text">
              <p className="profile-head__name">{session.user.name || "Student"}</p>
              {session.user.email && <p className="small muted profile-head__email">{session.user.email}</p>}
            </div>
          </div>
        ) : (
          <>
            <p className="small muted">You're using Rewise without an account, so nothing is kept after you close it.</p>
            <div className="row">
              <button type="button" className="btn btn--compact" onClick={() => store?.leaveGuest()}>
                Sign in or create an account
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card settings-card" aria-labelledby="set-study-h">
        <div className="settings-card__head">
          <h2 id="set-study-h">Your studies</h2>
          {session && profile && (
            <button type="button" className="btn btn--quiet settings-card__action" data-opens="profile" onClick={toProfile}>
              Change in your profile
              <IconChevron />
            </button>
          )}
        </div>
        {session && profile ? (
          <>
            <dl className="summary-list">
              <div>
                <dt>Class</dt>
                <dd>{profile.level ? LEVEL_LABELS[profile.level] : "Not set"}</dd>
              </div>
              <div>
                <dt>Board</dt>
                <dd>{profile.board ? BOARD_LABELS[profile.board] : "Not set"}</dd>
              </div>
              <div>
                <dt>Languages you speak</dt>
                <dd>{profile.speakingLanguages.length ? profile.speakingLanguages.map((l) => SPEAKING_LANGUAGES[l]).join(", ") : "Not set: all of them"}</dd>
              </div>
            </dl>
            <SyllabusStatus board={profile.board} level={profile.level} />
          </>
        ) : (
          <GuestStudy />
        )}
      </section>

      <SoundCheck />

      <section className="card settings-card settings-card--line" aria-labelledby="set-look-h">
        <h2 id="set-look-h">Appearance</h2>
        <ThemeOptions />
      </section>

      {account?.mode === "guest" ? (
        <section className="card settings-card" aria-labelledby="set-memory-h">
          <h2 id="set-memory-h">Memory</h2>
          <p className="small muted">Without an account Rewise doesn't remember anything about you between visits.</p>
        </section>
      ) : (
        <MemorySummaryCard title="Memory" />
      )}

      <section className="card settings-card" aria-labelledby="set-privacy-h">
        <h2 id="set-privacy-h">Privacy</h2>
        <p className="small muted">
          Rewise listens only while a session is running. Your voice goes to a speech service to become text and is not
          kept. Your words are sent to Rewise's AI to be checked; the server doesn't keep the transcript, which stays only on
          this phone.{" "}
          {session
            ? "Reports, your profile and what Rewise knows about you are kept with your account; deleting it deletes them. Signing out takes them off this phone."
            : "Without an account nothing is kept: it's cleared the next time you open Rewise."}
        </p>
      </section>
    </div>
  );
}
