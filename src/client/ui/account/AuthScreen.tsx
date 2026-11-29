import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, type AuthProvider, type AuthProvidersResponse } from "@shared/account";
import { AccountError, accountApi } from "../../account/api";
import { useAccount, useAccountStore } from "../../account/store";
import { LogoMark } from "../workspace/Workspace";

/** How a Google or Microsoft sign-in ended, from its redirect. "ok" never shows: the app opens instead. */
const OUTCOME_MESSAGES: Record<string, string> = {
  error: "Signing in didn't work. Try again, or use another way to sign in.",
  cancelled: "Sign-in was cancelled. Pick a way to continue.",
  unavailable: "That way of signing in isn't set up yet. Use your email instead.",
  "email-in-use": "An account already uses that email. Sign in with your email and password instead.",
};

const PROVIDER_LABEL: Record<AuthProvider, string> = {
  google: "Google",
  microsoft: "Microsoft",
};

function GoogleMark() {
  return (
    <svg className="provider-mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

function MicrosoftMark() {
  return (
    <svg className="provider-mark" viewBox="0 0 21 21" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}

type Mode = "signin" | "signup";

/**
 * The first screen until the student picks how to use Rewise: an account (Google, Microsoft, or email and a
 * password) or no account at all. Without one, nothing is kept after the visit.
 */
export default function AuthScreen({ api = accountApi }: { api?: Pick<typeof accountApi, "providers"> }) {
  const account = useAccount();
  const store = useAccountStore();
  const id = useId();
  const [providers, setProviders] = useState<AuthProvidersResponse | null>(null);
  const [mode, setMode] = useState<Mode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const outcome = account?.signInOutcome ? (OUTCOME_MESSAGES[account.signInOutcome] ?? null) : null;

  useEffect(() => {
    let live = true;
    api.providers().then(
      (p) => live && setProviders(p),
      // Offline or no server: email is the only way that might work once back; providers stay off.
      () => live && setProviders({ email: true, google: false, microsoft: false }),
    );
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!store || busy) return;
    setError(null);
    setBusy(true);
    try {
      if (mode === "signup")
        await store.signUp({
          name: name.trim(),
          email: email.trim(),
          password,
        });
      else await store.signIn({ email: email.trim(), password });
      // Success reloads the app; keep the form busy until it does.
    } catch (err) {
      setBusy(false);
      setError(err instanceof AccountError ? err.message : "Something went wrong. Try again.");
    }
  }

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  const emailOff = providers !== null && !providers.email;
  const errorId = `${id}-error`;

  return (
    <main className="screen screen--auth">
      <div className="screen__body auth">
        <div className="onboard-head">
          <LogoMark />
          <h1 className="picker-title" ref={headingRef} tabIndex={-1}>
            Welcome to Rewise
          </h1>
          <p className="muted">
            Sign in to keep your reports and what Rewise learns about you, on this phone and any other.
          </p>
        </div>

        {outcome && (
          <p className="notice notice--error" role="alert">
            {outcome}
          </p>
        )}

        <div className="auth__providers">
          {(["google", "microsoft"] as const).map((p) => {
            const ready = providers?.[p] === true;
            return (
              <button
                key={p}
                type="button"
                className="btn btn--outline btn--block provider-btn"
                disabled={!ready || busy}
                aria-describedby={providers && !ready ? `${id}-${p}-off` : undefined}
                onClick={() => store?.signInWith(p)}
              >
                {p === "google" ? <GoogleMark /> : <MicrosoftMark />}
                Continue with {PROVIDER_LABEL[p]}
                {providers && !ready && (
                  <span id={`${id}-${p}-off`} className="provider-btn__off">
                    Not set up yet
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="auth__or" aria-hidden="true">
          <span>or use your email</span>
        </div>

        <div className="auth__email">
          <div className="segmented" role="group" aria-label="Sign in or create an account">
            <button
              type="button"
              id={`${id}-mode-signin`}
              className="segmented__item"
              aria-pressed={mode === "signin"}
              onClick={() => switchMode("signin")}
            >
              Sign in
            </button>
            <button
              type="button"
              id={`${id}-mode-signup`}
              className="segmented__item"
              aria-pressed={mode === "signup"}
              onClick={() => switchMode("signup")}
            >
              Create account
            </button>
          </div>

          <form className="auth__form" onSubmit={(e) => void submit(e)}>
            {emailOff && (
              <p className="notice">Accounts aren't set up on this server yet. You can still use Rewise without one.</p>
            )}

            <fieldset className="fields" disabled={emailOff || busy}>
              {mode === "signup" && (
                <div className="field">
                  <label className="field__label" htmlFor={`${id}-name`}>
                    Your name
                  </label>
                  <input
                    id={`${id}-name`}
                    className="field__control"
                    type="text"
                    autoComplete="name"
                    required
                    maxLength={NAME_MAX}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              )}
              <div className="field">
                <label className="field__label" htmlFor={`${id}-email`}>
                  Email
                </label>
                <input
                  id={`${id}-email`}
                  className="field__control"
                  type="email"
                  inputMode="email"
                  autoComplete={mode === "signup" ? "email" : "username"}
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor={`${id}-password`}>
                  Password
                </label>
                <div className="field__with-action">
                  <input
                    id={`${id}-password`}
                    className="field__control"
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    required
                    minLength={mode === "signup" ? PASSWORD_MIN : 1}
                    maxLength={PASSWORD_MAX}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={
                      [mode === "signup" ? `${id}-pw-hint` : "", error ? errorId : ""].filter(Boolean).join(" ") ||
                      undefined
                    }
                  />
                  <button
                    type="button"
                    className="btn btn--quiet field__action"
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? "Hide" : "Show"}
                    <span className="visually-hidden"> password</span>
                  </button>
                </div>
                {mode === "signup" && (
                  <p id={`${id}-pw-hint`} className="field__hint">
                    At least {PASSWORD_MIN} characters.
                  </p>
                )}
              </div>
            </fieldset>

            {error && (
              <p id={errorId} className="notice notice--error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="btn btn--block auth__submit" disabled={emailOff || busy}>
              {busy && <span className="spinner" aria-hidden="true" />}
              {mode === "signup" ? "Create account" : "Sign in"}
            </button>
          </form>
        </div>
      </div>

      <div className="screen__actions auth__guest">
        <button
          type="button"
          className="btn btn--outline btn--block"
          disabled={busy}
          onClick={() => store?.continueAsGuest()}
        >
          Continue without an account
        </button>
        <p className="small muted">
          Without an account nothing is saved: your report lasts until you close Rewise, and it won't remember you next
          time.
        </p>
      </div>
    </main>
  );
}
