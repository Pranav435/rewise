import { useEffect, useState, type RefObject } from "react";
import { BOARD_LABELS, SPEAKING_LANGUAGES } from "@shared/account";
import { LEVEL_LABELS } from "@shared/level";
import type { Settings } from "@shared/storage";
import { useAccount, useAccountStore } from "../../account/store";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";
import { IconBack } from "../icons";
import { MemorySheet } from "../memory/MemorySheet";
import { closeHomePage, openHomePage } from "../navigation";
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
      await controller.settings.save({ ...(next.level ? { level: next.level } : {}), board: next.board, speakingLanguage: next.speakingLanguage });
    } catch {
      announce("Rewise couldn't save that. Try again.");
    }
  }

  return (
    <>
      <StudyFields value={{ level: settings.level, board: settings.board, speakingLanguage: settings.speakingLanguage }} onChange={(v) => void change(v)} />
      <SyllabusStatus board={settings.board} level={settings.level} />
    </>
  );
}

/** Settings: account, study details, appearance, memory and privacy. */
export function SettingsPage({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const account = useAccount();
  const store = useAccountStore();
  const [memoryOpen, setMemoryOpen] = useState(false);
  const session = account?.mode === "signed-in" ? account.session : null;
  const profile = session?.profile;

  return (
    <div className="ws-main settings-page">
      <div className="subview-head">
        <button type="button" className="btn btn--quiet" onClick={closeHomePage}>
          <IconBack />
          Back
        </button>
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="settings-page__title">
        Settings
      </h1>

      <section className="card settings-card" aria-labelledby="set-account-h">
        <h2 id="set-account-h">Account</h2>
        {session ? (
          <>
            <div className="profile-head profile-head--compact">
              <Avatar user={session.user} size="sm" />
              <div className="profile-head__text">
                <p className="profile-head__name">{session.user.name || "Student"}</p>
                {session.user.email && <p className="small muted profile-head__email">{session.user.email}</p>}
              </div>
            </div>
            <p className="small muted">Your reports and what Rewise learns about you are saved to your account.</p>
            <div className="row">
              <button type="button" className="btn btn--outline" onClick={() => openHomePage("profile")}>
                Your profile
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="small">You're using Rewise without an account.</p>
            <p className="small muted">
              Nothing is saved: reports last until you close Rewise, and it doesn't learn how you explain. Sign in to
              keep them.
            </p>
            <div className="row">
              <button type="button" className="btn" onClick={() => store?.leaveGuest()}>
                Sign in or create an account
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card settings-card" aria-labelledby="set-study-h">
        <h2 id="set-study-h">Your studies</h2>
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
                <dt>Language you speak</dt>
                <dd>{SPEAKING_LANGUAGES[profile.speakingLanguage ?? "hinglish"]}</dd>
              </div>
            </dl>
            <SyllabusStatus board={profile.board} level={profile.level} />
            <div className="row">
              <button type="button" className="btn btn--outline" onClick={() => openHomePage("profile")}>
                Change in your profile
              </button>
            </div>
          </>
        ) : (
          <GuestStudy />
        )}
      </section>

      <section className="card settings-card" aria-labelledby="set-look-h">
        <h2 id="set-look-h">Appearance</h2>
        <ThemeOptions />
      </section>

      <section className="card settings-card" aria-labelledby="set-memory-h">
        <h2 id="set-memory-h">Memory</h2>
        {session ? (
          <>
            <p className="small muted">
              Rewise remembers how you talk, explain and study, so its help sounds more like you. You can see,
              correct or turn this off.
            </p>
            <div className="row">
              <button type="button" className="btn btn--outline" onClick={() => setMemoryOpen(true)}>
                What Rewise knows about you
              </button>
            </div>
          </>
        ) : (
          <p className="small muted">Without an account Rewise doesn't remember anything about you between visits.</p>
        )}
      </section>

      <section className="card settings-card" aria-labelledby="set-privacy-h">
        <h2 id="set-privacy-h">Privacy</h2>
        <p className="small">
          Rewise listens only while a session is running. Your voice goes to a speech service to become text and is
          not kept. Transcripts stay on this phone.
        </p>
        <p className="small muted">
          {session
            ? "Reports, your profile and what Rewise knows about you are stored with your account so they follow you to other devices. Deleting your account deletes them."
            : "Without an account nothing leaves this phone except to be marked, and nothing is kept after you close Rewise."}
        </p>
      </section>

      {memoryOpen && <MemorySheet onClose={() => setMemoryOpen(false)} />}
    </div>
  );
}
