import type { ReactNode } from "react";
import { TopBar } from "./TopBar";

/**
 * A plain page: the top bar over one column. The student's sessions and the account pages (profile, settings, what
 * Rewise knows) use it; a new session and a report use the workspace instead.
 * index.html paints a static copy of the sessions page's first frame in it; keep the two in step.
 */
export function PageShell({
  onBack,
  wide = false,
  children,
}: {
  /** The account pages: Back in place of the name. */
  onBack?: () => void;
  /** Room for two or three columns of session cards on wide screens. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`page${wide ? " page--wide" : ""}`}>
      <TopBar onBack={onBack} />
      <main className="page-main">{children}</main>
    </div>
  );
}
