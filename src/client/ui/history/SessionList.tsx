import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { useEffect, useRef } from "react";
import { useAccount } from "../../account/store";
import { Sheet } from "../Sheet";
import { IconTrash } from "../icons";
import { bandNames, formatDuration, formatWhen } from "./format";

export interface DeleteTarget {
  session: SessionRecord;
  when: string;
}

interface Props {
  sessions: SessionRecord[];
  reports: ReadonlyMap<string, Report | null>;
  now: number;
  onOpen: (session: SessionRecord) => void;
  onDelete: (target: DeleteTarget) => void;
  /** Called with a row's id once it is near the viewport, so reports load in batches as the list scrolls. */
  onVisible?: (ids: string[]) => void;
}

/** "(1 of 2)" for sessions from the same minute (same `when`), so button names stay unique; "" otherwise. */
function uniqueSuffixes(whens: string[]): string[] {
  const total = new Map<string, number>();
  for (const w of whens) total.set(w, (total.get(w) ?? 0) + 1);
  const seen = new Map<string, number>();
  return whens.map((w) => {
    const n = (seen.get(w) ?? 0) + 1;
    seen.set(w, n);
    return total.get(w)! > 1 ? ` (${n} of ${total.get(w)})` : "";
  });
}

/** Reports "near the viewport" rows to `onVisible`; without IntersectionObserver every row counts as visible. */
function useRowVisibility(ids: string[], onVisible: ((ids: string[]) => void) | undefined) {
  const listRef = useRef<HTMLUListElement>(null);
  const key = ids.join("\u0000");
  useEffect(() => {
    if (!onVisible) return;
    const list = listRef.current;
    if (!list || typeof IntersectionObserver === "undefined") {
      onVisible(ids);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting);
        if (seen.length === 0) return;
        for (const e of seen) observer.unobserve(e.target);
        onVisible(seen.map((e) => (e.target as HTMLElement).dataset.sessionId!));
      },
      { rootMargin: "300px 0px" },
    );
    for (const li of list.querySelectorAll<HTMLElement>("li[data-session-id]")) observer.observe(li);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `ids`
  }, [key, onVisible]);
  return listRef;
}

export function SessionRows({ sessions, reports, now, onOpen, onDelete, onVisible }: Props) {
  const whens = sessions.map((s) => formatWhen(s.startedAt, now));
  const suffixes = uniqueSuffixes(whens);
  const listRef = useRowVisibility(
    sessions.map((s) => s.id),
    onVisible,
  );
  return (
    // role="list" restores list semantics that Safari drops when list-style is none.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="session-list" role="list" ref={listRef}>
      {sessions.map((s, i) => {
        const when = whens[i]!;
        const suffix = suffixes[i]!;
        const report = reports.get(s.id);
        // A session whose re-analysis is waiting keeps its old report reachable.
        const hasReport = s.status === "analysed" || (s.status === "pending-analysis" && !!report);
        const updating = s.status === "pending-analysis" && hasReport;
        const bands = hasReport ? bandNames(report) : [];
        const title = hasReport ? (s.title ?? "No topics heard") : "Report pending";
        const meta = (
          <span className="session-row__meta">
            {when}
            {" · "}
            {formatDuration(s.durationMs)}
          </span>
        );
        return (
          <li key={s.id} className="session-row" data-session-id={s.id} data-pending={!hasReport || undefined}>
            {!hasReport ? (
              <div className="session-row__main">
                {meta}
                <span className="session-row__title">{title}</span>
                <span className="session-row__note">Rewise will make this report when you're online.</span>
              </div>
            ) : (
              <button
                type="button"
                className="session-row__main"
                aria-label={[
                  when,
                  formatDuration(s.durationMs).toLowerCase(),
                  title,
                  updating ? "Updating report" : bands.join(", "),
                ]
                  .filter((x) => x)
                  .join(", ") + suffix}
                onClick={() => onOpen(s)}
              >
                <span className="session-row__text">
                  {meta}
                  <span className="session-row__title" title={title}>{title}</span>
                  {/* The line's height is always reserved, so rows do not jump when band names arrive. */}
                  <span className="session-row__bands" style={{ minHeight: "1.75rem" }}>
                    {updating ? (
                      <span className="session-row__note">Updating report…</span>
                    ) : (
                      bands.map((b) => (
                        <span key={b} className="band-chip">
                          {b}
                        </span>
                      ))
                    )}
                  </span>
                </span>
              </button>
            )}
            <button
              type="button"
              className="btn btn--icon session-row__delete"
              aria-label={`Delete session from ${when}${suffix}`}
              onClick={() => onDelete({ session: s, when })}
            >
              <IconTrash />
              <span className="visually-hidden">Delete</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function DeleteSessionSheet({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const signedIn = useAccount()?.mode === "signed-in";
  return (
    <Sheet title="Delete this session?" onClose={onCancel} showClose={false}>
      <p className="muted">
        {signedIn
          ? "Its transcript and report are removed from this phone, and the report from your account."
          : "Its transcript and report are removed from this phone."}
      </p>
      <div className="stack">
        <button type="button" className="btn btn--danger btn--block" onClick={onConfirm}>
          Delete
        </button>
        <button type="button" className="btn btn--outline btn--block" onClick={onCancel}>
          Keep it
        </button>
      </div>
    </Sheet>
  );
}
