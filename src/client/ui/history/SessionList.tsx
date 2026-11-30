import { LEVEL_LABELS } from "@shared/level";
import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { useEffect, useRef } from "react";
import { useAccount } from "../../account/store";
import { MenuButton, type MenuItem } from "../Menu";
import { Sheet } from "../Sheet";
import { IconMore } from "../icons";
import { bandNames, formatDuration, formatWhen } from "./format";

/** A session a row's menu acts on, with what the row shows for it. */
export interface SessionTarget {
  session: SessionRecord;
  /** "Today, 7:40 pm". */
  when: string;
  /** The name shown: the student's own, else the topics Rewise heard. */
  title: string;
}

/** Kept for the delete flow (useDeleteSession). */
export type DeleteTarget = SessionTarget;

interface Props {
  sessions: SessionRecord[];
  reports: ReadonlyMap<string, Report | null>;
  now: number;
  /** The student's own names for sessions (the library), shown instead of the topics Rewise heard. */
  names?: Readonly<Record<string, string>>;
  /** Added to a row's meta line (on a pinned row, the category it is in). */
  note?: (session: SessionRecord) => string | null;
  /** " (1 of 2)" by session id for rows whose names would otherwise repeat; computed here when absent. */
  suffixes?: ReadonlyMap<string, string>;
  onOpen: (session: SessionRecord) => void;
  /** What the row's ⋯ menu offers. */
  actions: (target: SessionTarget) => MenuItem[];
  /** Called with a row's id once it is near the viewport, so reports load in batches as the list scrolls. */
  onVisible?: (ids: string[]) => void;
}

/** " (1 of 2)" for sessions from the same minute (same `when`), so button names stay unique; "" otherwise. */
export function uniqueSuffixes(sessions: readonly SessionRecord[], now: number): Map<string, string> {
  const whens = sessions.map((s) => formatWhen(s.startedAt, now));
  const total = new Map<string, number>();
  for (const w of whens) total.set(w, (total.get(w) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(
    sessions.map((s, i) => {
      const w = whens[i]!;
      const n = (seen.get(w) ?? 0) + 1;
      seen.set(w, n);
      return [s.id, total.get(w)! > 1 ? ` (${n} of ${total.get(w)})` : ""];
    }),
  );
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

/** How a session went, 0..1: its topics' meters averaged (src/core/meter.ts). Null without a complete report. */
export function sessionLevel(report: Report | null | undefined): number | null {
  if (!report || report.status !== "complete" || report.topics.length === 0) return null;
  return report.topics.reduce((sum, t) => sum + t.meter, 0) / report.topics.length;
}

/** The title a session shows: the student's own name, else the topics Rewise heard. */
export function sessionTitle(session: SessionRecord, hasReport: boolean, names?: Readonly<Record<string, string>>): string {
  return names?.[session.id] ?? (hasReport ? (session.title ?? "No topics heard") : "Report pending");
}

export function SessionRows({ sessions, reports, now, names, note, suffixes, onOpen, actions, onVisible }: Props) {
  const own = suffixes ?? uniqueSuffixes(sessions, now);
  const listRef = useRowVisibility(
    sessions.map((s) => s.id),
    onVisible,
  );
  return (
    // role="list" restores list semantics that Safari drops when list-style is none.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="session-list" role="list" ref={listRef}>
      {sessions.map((s) => {
        const when = formatWhen(s.startedAt, now);
        const suffix = own.get(s.id) ?? "";
        const report = reports.get(s.id);
        // A session whose re-analysis is waiting keeps its old report reachable.
        const hasReport = s.status === "analysed" || (s.status === "pending-analysis" && !!report);
        const updating = s.status === "pending-analysis" && hasReport;
        const bands = hasReport ? bandNames(report) : [];
        const title = sessionTitle(s, hasReport, names);
        const extra = note?.(s);
        const level = LEVEL_LABELS[s.level] ?? "";
        const meta = (
          <span className="session-row__meta">
            {[when, formatDuration(s.durationMs), level, extra].filter(Boolean).join(" · ")}
          </span>
        );
        const level01 = hasReport && !updating ? sessionLevel(report) : null;
        return (
          <li key={s.id} className="session-row" data-session-id={s.id} data-pending={!hasReport || undefined}>
            {!hasReport ? (
              <div className="session-row__main">
                <span className="session-row__title">{title}</span>
                {meta}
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
                  <span className="session-row__title" title={title}>
                    {title}
                  </span>
                  {meta}
                  {/* The line's height is always reserved, so rows do not jump when the report's levels arrive. */}
                  <span className="session-row__bands" style={{ minHeight: "1.75rem" }}>
                    {updating ? (
                      <span className="session-row__note">Updating report…</span>
                    ) : (
                      <>
                        {/* How it went at a glance: the topics' meters, averaged. Never a number; the names say it. */}
                        {level01 !== null && (
                          <span className="level-bar" aria-hidden="true">
                            <span className="level-bar__fill" style={{ transform: `scaleX(${Math.max(0.04, level01)})` }} />
                          </span>
                        )}
                        <span className="band-names">
                          {bands.map((b) => (
                            <span key={b} className="band-name">
                              {b}
                            </span>
                          ))}
                        </span>
                      </>
                    )}
                  </span>
                </span>
              </button>
            )}
            <MenuButton
              className="session-row__more"
              label={`Options for the session from ${when}${suffix}`}
              items={actions({ session: s, when, title })}
            >
              <IconMore />
            </MenuButton>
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
