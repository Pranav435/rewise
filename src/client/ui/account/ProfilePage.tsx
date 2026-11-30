import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, type AccountSession, type AccountUser } from "@shared/account";
import { AccountError } from "../../account/api";
import { useAccountStore, type AccountStore } from "../../account/store";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";
import { IconBack } from "../icons";
import { MemorySummaryCard } from "../memory/MemoryCards";
import { closeHomePage } from "../navigation";
import { StudyFields, SyllabusStatus, type StudyValues } from "./StudyFields";

const METHOD_LABELS: Record<AccountUser["methods"][number], string> = {
  password: "email and password",
  google: "Google",
};

function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

function errorText(err: unknown): string {
  return err instanceof AccountError ? err.message : "Rewise couldn't save that. Try again.";
}

/** The student's picture, or their first initial on a marigold disc. */
export function Avatar({ user, size = "md" }: { user: AccountUser; size?: "sm" | "md" }) {
  const [broken, setBroken] = useState(false);
  const initial = (user.name.trim()[0] ?? user.email?.[0] ?? "?").toUpperCase();
  return (
    <span className={`avatar avatar--${size}`} aria-hidden="true">
      {user.avatarUrl && !broken ? (
        <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        initial
      )}
    </span>
  );
}

/** Name, class, board, speaking language and school: one form, one Save; then the syllabus the saved ones bring. */
function DetailsCard({ session, store }: { session: AccountSession; store: AccountStore }) {
  const controller = useSessionController();
  const id = useId();
  const saved = session.profile;
  const [name, setName] = useState(session.user.name);
  const [study, setStudy] = useState<StudyValues>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty =
    name.trim() !== session.user.name ||
    study.level !== saved.level ||
    study.board !== saved.board ||
    (study.speakingLanguage ?? "hinglish") !== (saved.speakingLanguage ?? "hinglish") ||
    (study.school ?? "").trim() !== (saved.school ?? "");

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty || busy) return;
    if (!name.trim()) {
      setError("Enter your name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await store.updateProfile({
        name: name.trim(),
        level: study.level,
        board: study.board,
        speakingLanguage: study.speakingLanguage,
        school: study.school?.trim() || null,
      });
      const p = next.profile;
      // Sessions read these from settings: keep this phone in step at once.
      await controller.settings.save({ ...(p.level ? { level: p.level } : {}), board: p.board, speakingLanguage: p.speakingLanguage });
      // The saved profile re-keys this card (ProfilePage), so the form starts again from what was saved.
      announce("Profile saved.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>About you</h2>
      <p className="small muted">All optional. Your class and board pick the syllabus you're checked against; your language helps Rewise hear you.</p>
      <form className="stack-form" onSubmit={(e) => void save(e)}>
        <div className="field">
          <label className="field__label" htmlFor={`${id}-name`}>
            Name
          </label>
          <input
            id={`${id}-name`}
            className="field__control"
            type="text"
            autoComplete="name"
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <StudyFields value={study} onChange={setStudy} withSchool />
        {error && (
          <p className="notice notice--error" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="btn" disabled={!dirty || busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            Save
          </button>
        </div>
      </form>
      <SyllabusStatus board={saved.board} level={saved.level} />
    </section>
  );
}

/** Change the password, or add one to an account made with Google: one line in the Account card until opened. */
function PasswordSection({ session, store }: { session: AccountSession; store: AccountStore }) {
  const id = useId();
  const hasPassword = session.user.methods.includes("password");
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) firstRef.current?.focus();
  }, [open]);

  if (!session.user.email) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await store.changePassword({ ...(hasPassword ? { current } : {}), next });
      setOpen(false);
      setCurrent("");
      setNext("");
      setDone(true);
      announce(hasPassword ? "Password changed." : "Password added.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-sub" role="group" aria-labelledby={`${id}-h`}>
      <div className="settings-line">
        <div className="settings-line__text">
          <h3 id={`${id}-h`} className="settings-sub__title">
            Password
          </h3>
          <p className="small muted">
            {done && !open
              ? hasPassword
                ? "Your password was changed."
                : "You can now sign in with your email too."
              : hasPassword
                ? "Changing it signs you out everywhere else."
                : `Add one to also sign in with ${session.user.email}.`}
          </p>
        </div>
        {!open && (
          <button
            type="button"
            className="btn btn--outline btn--compact"
            onClick={() => {
              setOpen(true);
              setDone(false);
            }}
          >
            {hasPassword ? "Change password" : "Add a password"}
          </button>
        )}
      </div>
      {open && (
        <form className="stack-form" onSubmit={(e) => void submit(e)}>
          {/* Lets password managers file the new password under the right account. */}
          <input type="email" autoComplete="username" value={session.user.email} readOnly hidden />
          {hasPassword && (
            <div className="field">
              <label className="field__label" htmlFor={`${id}-current`}>
                Current password
              </label>
              <input
                id={`${id}-current`}
                ref={firstRef}
                className="field__control"
                type="password"
                autoComplete="current-password"
                required
                maxLength={PASSWORD_MAX}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label className="field__label" htmlFor={`${id}-next`}>
              New password
            </label>
            <input
              id={`${id}-next`}
              ref={hasPassword ? undefined : firstRef}
              className="field__control"
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN}
              maxLength={PASSWORD_MAX}
              value={next}
              aria-describedby={`${id}-hint`}
              onChange={(e) => setNext(e.target.value)}
            />
            <p id={`${id}-hint`} className="field__hint">
              At least {PASSWORD_MIN} characters.
            </p>
          </div>
          {error && (
            <p className="notice notice--error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button type="submit" className="btn" disabled={busy}>
              {hasPassword ? "Change password" : "Add password"}
            </button>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** The password, sign out, and deleting the account (with a confirmation that lands on the safe choice). */
function AccountCard({ session, store }: { session: AccountSession; store: AccountStore }) {
  const controller = useSessionController();
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) keepRef.current?.focus({ preventScroll: true });
  }, [confirming]);

  async function signOut() {
    setBusy(true);
    await store.signOut().catch(() => setBusy(false));
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await store.deleteAccount(async () => {
        // The account is gone on the server; take this phone's copy with it.
        for (const s of await controller.history.list()) await controller.history.delete(s.id);
        await controller.memory.forgetAll();
      });
    } catch (err) {
      setBusy(false);
      setError(err instanceof AccountError ? err.message : "Rewise couldn't delete your account. Try again.");
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>Account</h2>
      <PasswordSection session={session} store={store} />
      <div className="row settings-sub">
        <button type="button" className="btn btn--outline btn--compact" disabled={busy} onClick={() => void signOut()}>
          Sign out
        </button>
        {!confirming && (
          <button type="button" className="btn btn--quiet btn--quiet-danger" onClick={() => setConfirming(true)}>
            Delete account
          </button>
        )}
      </div>
      {confirming && (
        <div className="memory__confirm" role="group" aria-labelledby={`${id}-confirm`}>
          <p id={`${id}-confirm`} className="small">
            <strong>Delete your account?</strong> Your profile, saved reports and what Rewise knows about you are
            deleted from your account and this phone. This can't be undone.
          </p>
          {error && (
            <p className="notice notice--error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button type="button" className="btn" ref={keepRef} disabled={busy} onClick={() => setConfirming(false)}>
              Keep my account
            </button>
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove()}>
              Delete account
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Profile: who is signed in, their study details, the syllabus Rewise uses, what Rewise knows, password, sign out. */
export function ProfilePage({ session, headingRef }: { session: AccountSession; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const store = useAccountStore();
  if (!store) return null;
  const { user, profile } = session;
  return (
    <div className="ws-main settings-page">
      <div className="subview-head">
        <button type="button" className="btn btn--quiet" onClick={closeHomePage}>
          <IconBack />
          Back
        </button>
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="settings-page__title">
        Your profile
      </h1>

      <section className="profile-head" aria-label="Signed in">
        <Avatar user={user} />
        <div className="profile-head__text">
          <p className="profile-head__name">{user.name || "Student"}</p>
          {user.email && <p className="small muted profile-head__email">{user.email}</p>}
          <p className="small muted">Signs in with {joinWords(user.methods.map((m) => METHOD_LABELS[m]))}</p>
        </div>
      </section>

      {/* Keyed by the saved profile so the form restarts from it after a save elsewhere. */}
      <DetailsCard key={`${session.user.name}|${JSON.stringify(profile)}`} session={session} store={store} />

      <MemorySummaryCard title="What Rewise knows about you" />

      <AccountCard session={session} store={store} />
    </div>
  );
}
