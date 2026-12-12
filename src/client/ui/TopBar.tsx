import { useAccount, useAccountStore } from "../account/store";
import { Avatar } from "./account/ProfilePage";
import { IconBack, IconSettings } from "./icons";
import { openHomePage } from "./navigation";
import { ThemeButton } from "./ThemeButton";
import { LogoMark } from "./workspace/Workspace";

/**
 * Every screen but the listening one has the same top bar: the way back (or the name, where there is nowhere to go
 * back to) on the left, the profile and Settings on the right. It stays on screen as the page scrolls.
 */

/** Back to where this screen was opened from. `label` names the destination for screen readers. */
export function BackButton({ text = "Back", label, onClick }: { text?: string; label?: string; onClick: () => void }) {
  return (
    <button type="button" className="btn btn--quiet back-btn" aria-label={label} onClick={onClick}>
      <IconBack />
      <span className="back-btn__text">{text}</span>
    </button>
  );
}

/**
 * The profile (or Sign in) and Settings. Without accounts wired (component tests, the fallback start), there is no
 * Settings page to hold the theme, so the theme switch stands here instead.
 */
export function AccountActions() {
  const account = useAccount();
  const accounts = useAccountStore();
  if (!account) return <ThemeButton />;
  const session = account.mode === "signed-in" ? account.session : null;
  return (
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
}

/** The top bar of a plain page (outside the workspace, which builds its own from the same parts). */
export function TopBar({ onBack, backText, backLabel }: { onBack?: () => void; backText?: string; backLabel?: string }) {
  return (
    <header className="page-top">
      {onBack ? (
        <BackButton text={backText} label={backLabel} onClick={onBack} />
      ) : (
        <span className="brand">
          <LogoMark />
          <span className="brand__name">Rewise</span>
        </span>
      )}
      <div className="page-top__actions">
        <AccountActions />
      </div>
    </header>
  );
}
