import { useId } from "react";
import type { Category } from "@shared/library";
import type { KeyPoint, Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import { IconMissed, IconSearch, IconWrong } from "../icons";
import { formatDuration, formatWhen } from "../history/format";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface WeekNumbers {
  sessions: number;
  ms: number;
  doubts: number;
}

/** The last seven days: how many sessions, how long spent explaining, how many doubts parked. Counts, never scores. */
export function weekNumbers(sessions: readonly SessionRecord[], reports: ReadonlyMap<string, Report | null>, now: number): WeekNumbers {
  const recent = sessions.filter((s) => s.startedAt > now - WEEK_MS && s.startedAt <= now + 60_000);
  return {
    sessions: recent.length,
    ms: recent.reduce((sum, s) => sum + Math.max(0, s.durationMs || 0), 0),
    // The report's doubts are the final word; before it is read, the live counter's.
    doubts: recent.reduce((sum, s) => sum + (reports.get(s.id)?.doubts.length ?? s.doubtCount ?? 0), 0),
  };
}

/** Three quiet figures: a label and a value each. */
export function WeekSummary({ numbers }: { numbers: WeekNumbers }) {
  const id = useId();
  const tiles = [
    { label: numbers.sessions === 1 ? "Session" : "Sessions", value: String(numbers.sessions) },
    { label: "Spent explaining", value: numbers.sessions === 0 ? "0 min" : formatDuration(numbers.ms) },
    { label: numbers.doubts === 1 ? "Doubt parked" : "Doubts parked", value: String(numbers.doubts) },
  ];
  return (
    <section className="week" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="week__title">
        Last 7 days
      </h2>
      <dl className="week__tiles">
        {tiles.map((t) => (
          <div key={t.label} className="stat">
            <dt className="stat__label">{t.label}</dt>
            <dd className="stat__value">{t.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export interface ToFix {
  verdict: "missed" | "wrong";
  statement: string;
  topic: string;
}

/** What a report marked missed or wrong, core points first, at most `max`. */
export function toFix(report: Report | null | undefined, max = 3): ToFix[] {
  if (!report || report.status !== "complete") return [];
  const out: Array<ToFix & { core: boolean }> = [];
  for (const t of report.topics)
    for (const k of t.keyPoints as KeyPoint[])
      if (k.verdict === "missed" || k.verdict === "wrong")
        out.push({ verdict: k.verdict, statement: k.statement, topic: t.title, core: k.importance === "core" });
  return out
    .sort((a, b) => Number(b.core) - Number(a.core))
    .slice(0, max)
    .map(({ core: _core, ...rest }) => {
      void _core;
      return rest;
    });
}

/** The latest session, and what its report says to go over: the first thing worth doing when the app opens. */
export function PickUp({
  session,
  title,
  items,
  now,
  onOpen,
}: {
  session: SessionRecord;
  title: string;
  items: ToFix[];
  now: number;
  onOpen: () => void;
}) {
  const id = useId();
  return (
    <section className="card pickup" aria-labelledby={`${id}-h`}>
      <div className="pickup__head">
        <h2 id={`${id}-h`} className="pickup__kicker">
          Pick up where you left off
        </h2>
        <p className="pickup__when">{formatWhen(session.startedAt, now)}</p>
      </div>
      <p className="pickup__title">{title}</p>
      <p className="small muted">To go over before your next session:</p>
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops list semantics when list-style is none */}
      <ul className="pickup__list" role="list">
        {items.map((it, i) => (
          <li key={i} className={`pickup__item pickup__item--${it.verdict}`}>
            {it.verdict === "wrong" ? <IconWrong /> : <IconMissed />}
            <span>
              <span className="visually-hidden">{it.verdict === "wrong" ? "Wrong: " : "Missed: "}</span>
              {it.statement}
            </span>
          </li>
        ))}
      </ul>
      <div className="row">
        {/* Its tap area covers the whole card (owner, 2026-12-13): a tap anywhere on it opens the report, and it is
            still one button for a keyboard or screen reader. */}
        <button type="button" className="btn btn--outline pickup__open" onClick={onOpen}>
          Open the report
        </button>
      </div>
    </section>
  );
}

export type Filter = "all" | "none" | string;

/** Search by name or topic, and (with categories) show one category at a time. */
export function LibraryTools({
  query,
  onQuery,
  filter,
  onFilter,
  categories,
  search = true,
  action,
}: {
  query: string;
  onQuery: (q: string) => void;
  filter: Filter;
  onFilter: (f: Filter) => void;
  categories: readonly Category[];
  /** Off before there is anything to search. */
  search?: boolean;
  /** New category, at the end of the search row. */
  action?: React.ReactNode;
}) {
  const id = useId();
  const options: Array<{ id: Filter; name: string }> = [{ id: "all", name: "All" }, ...categories, { id: "none", name: "Uncategorised" }];
  return (
    <div className="library-tools">
      <div className="library-tools__row">
        {search && (
        <div className="search">
          <IconSearch className="search__icon" />
          <label htmlFor={`${id}-q`} className="visually-hidden">
            Search your sessions
          </label>
          <input
            id={`${id}-q`}
            className="search__input"
            type="search"
            placeholder="Search your sessions"
            autoComplete="off"
            enterKeyHint="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
          />
        </div>
        )}
        {action}
      </div>
      {categories.length > 0 && (
        <div className="filter" role="group" aria-label="Show">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              className="filter__item"
              aria-pressed={filter === o.id}
              onClick={() => onFilter(o.id)}
            >
              {o.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
