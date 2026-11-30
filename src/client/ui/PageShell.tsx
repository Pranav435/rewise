import type { ReactNode } from "react";
import { ThemeButton } from "./ThemeButton";
import { LogoMark } from "./workspace/Workspace";

/**
 * A plain page: the top bar (the name, then the account and Settings) over one column. The student's sessions and the
 * account pages (profile, settings, what Rewise knows) use it; a new session uses the workspace instead.
 * index.html paints a static copy of the sessions page's first frame in it; keep the two in step.
 */
export function PageShell({
  actions,
  themeButton = false,
  wide = false,
  children,
}: {
  actions?: ReactNode;
  /** The top bar's Light/Dark switch, where Settings is not offered (no accounts wired). */
  themeButton?: boolean;
  /** Room for two or three columns of session cards on wide screens. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`page${wide ? " page--wide" : ""}`}>
      <header className="page-top">
        <span className="brand">
          <LogoMark />
          <span className="brand__name">Rewise</span>
        </span>
        <div className="page-top__actions">
          {actions}
          {themeButton && <ThemeButton />}
        </div>
      </header>
      <main className="page-main">{children}</main>
    </div>
  );
}
