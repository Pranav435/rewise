import type { Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { Sheet } from "../Sheet";
import { IconChevron } from "../icons";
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
}

/** "Delete session from Today, 7:40 pm"; sessions from the same minute get "(1 of 2)" so names stay unique. */
function deleteLabels(whens: string[]): string[] {
  const total = new Map<string, number>();
  for (const w of whens) total.set(w, (total.get(w) ?? 0) + 1);
  const seen = new Map<string, number>();
  return whens.map((w) => {
    const n = (seen.get(w) ?? 0) + 1;
    seen.set(w, n);
    return total.get(w)! > 1 ? `Delete session from ${w} (${n} of ${total.get(w)})` : `Delete session from ${w}`;
  });
}

export function SessionRows({ sessions, reports, now, onOpen, onDelete }: Props) {
  const whens = sessions.map((s) => formatWhen(s.startedAt, now));
  const labels = deleteLabels(whens);
  return (
    // role="list" restores list semantics that Safari drops when list-style is none.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="session-list" role="list">
      {sessions.map((s, i) => {
        const when = whens[i]!;
        const pending = s.status !== "analysed";
        const bands = pending ? [] : bandNames(reports.get(s.id));
        const title = pending ? "Report pending" : (s.title ?? "No topics heard");
        const meta = (
          <span className="session-row__meta">
            {when}
            <span aria-hidden="true"> · </span>
            <span className="visually-hidden">, </span>
            {formatDuration(s.durationMs)}
          </span>
        );
        return (
          <li key={s.id} className="session-row" data-pending={pending || undefined}>
            {pending ? (
              <div className="session-row__main">
                {meta}
                <span className="session-row__title">{title}</span>
                <span className="session-row__note">Rewise will make this report when you're online.</span>
              </div>
            ) : (
              <button type="button" className="session-row__main" onClick={() => onOpen(s)}>
                <span className="session-row__text">
                  {meta}
                  <span className="session-row__title">{title}</span>
                  {bands.length > 0 && <span className="session-row__bands">{bands.join(" · ")}</span>}
                </span>
                <IconChevron />
              </button>
            )}
            <button
              type="button"
              className="btn btn--quiet session-row__delete"
              aria-label={labels[i]}
              onClick={() => onDelete({ session: s, when })}
            >
              Delete
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function DeleteSessionSheet({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <Sheet title="Delete this session?" onClose={onCancel} showClose={false}>
      <p>Its transcript and report are removed from this phone.</p>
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
