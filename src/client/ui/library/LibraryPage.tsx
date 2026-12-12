import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { CATEGORY_NAME_MAX, SESSION_NAME_MAX, type Category } from "@shared/library";
import type { SessionRecord } from "@shared/storage";
import { categoryOf, cleanName, groupSessions } from "../../../core/library";
import { useLibrary, useMemory, useSessionController } from "../../session/context";
import { announce } from "../announce";
import { MenuButton, type MenuItem } from "../Menu";
import { IconChevron, IconFolder, IconFolderPlus, IconMissed, IconMore, IconPen, IconPin, IconPlus, IconSolid, IconTrash, IconWrong } from "../icons";
import { SessionRows, sessionTitle, uniqueSuffixes, type SessionTarget } from "../history/SessionList";
import { useDeleteSession } from "../history/useDeleteSession";
import { useSessionHistory } from "../history/useSessionHistory";
import { MemoryCard } from "../memory/MemoryCards";
import { DeleteCategorySheet, MoveSheet, NameSheet, messageOf } from "./LibrarySheets";
import { LibraryTools, PickUp, WeekSummary, toFix, weekNumbers, type Filter } from "./LibraryOverview";

type OpenSheet =
  | { kind: "new-category"; thenMove?: SessionTarget }
  | { kind: "rename-category"; category: Category }
  | { kind: "delete-category"; category: Category; count: number }
  | { kind: "rename-session"; target: SessionTarget; auto: string }
  | { kind: "move"; target: SessionTarget };

const countText = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);

/** Which groups this viewer folded away: a per-device convenience, so it lives in localStorage. */
const COLLAPSED_KEY = "rewise:library-collapsed";
function readCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
function writeCollapsed(keys: Set<string>): void {
  try {
    if (keys.size) localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
    else localStorage.removeItem(COLLAPSED_KEY);
  } catch {
    /* storage unavailable: folding lasts for this visit */
  }
}

/**
 * Where the app opens: the student's sessions, and the way to a new one. Pinned sessions first, then the student's
 * categories in their order, then the sessions in none. Each session's ⋯ menu pins, renames, moves or deletes it;
 * each category's renames or deletes it (its sessions stay).
 */
export function LibraryPage({
  headingRef,
  notices,
  organise,
  guest,
  onNew,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Cards above the list: the privacy note, the guest card, an unfinished session. */
  notices?: ReactNode;
  /** Categories, pins and names. Off without an account: nothing is kept, so there is nothing to organise. */
  organise: boolean;
  guest: boolean;
  onNew: () => void;
}) {
  const controller = useSessionController();
  const history = useSessionHistory();
  const { library } = useLibrary();
  const memory = useMemory();
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const del = useDeleteSession(history.refresh, () => headingRef.current?.focus({ preventScroll: true }));
  const sessions = history.sessions;
  const ids = useId();

  const grouped = useMemo(() => (sessions ? groupSessions(sessions, library) : null), [sessions, library]);
  const suffixes = useMemo(
    () => uniqueSuffixes(grouped ? [...grouped.pinned, ...grouped.groups.flatMap((g) => g.sessions)] : [], history.now),
    [grouped, history.now],
  );

  /**
   * A session that just moved (pinned, unpinned, moved) is drawn afresh in its new group, so the menu button that had
   * focus is gone: focus follows the session to its new place once the browser has drawn it there (two frames).
   * Focused any sooner, WebKit left the button untappable: a tap on it ended on the row and opened no menu (6 runs in
   * 8 in the end-to-end tests; none in 24 after). Skipped if the student has put focus somewhere else meanwhile, and
   * cancelled with the page.
   */
  const follow = useRef(0);
  useEffect(() => () => cancelAnimationFrame(follow.current), []);
  const setFollow = (sessionId: string) => {
    const before = document.activeElement;
    cancelAnimationFrame(follow.current);
    follow.current = requestAnimationFrame(() => {
      follow.current = requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== before && now !== document.body && now.isConnected) return;
        const row = Array.from(document.querySelectorAll<HTMLElement>("li[data-session-id]")).find((li) => li.dataset.sessionId === sessionId);
        row?.querySelector<HTMLElement>(".session-row__more")?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: "nearest" });
      });
    });
  };

  const hasReport = (s: SessionRecord) => s.status === "analysed" || (s.status === "pending-analysis" && !!history.reports.get(s.id));

  async function change(run: () => Promise<unknown>, done: string, sessionId?: string) {
    try {
      await run();
      if (sessionId) setFollow(sessionId);
      announce(done);
    } catch (e) {
      announce(messageOf(e));
    }
  }

  async function openSession(session: SessionRecord) {
    const r = await controller.history.getReport(session.id);
    if (r) controller.dispatch({ type: "OPEN_REPORT", report: r });
  }

  const actions = (t: SessionTarget): MenuItem[] => {
    const id = t.session.id;
    const pinned = id in library.pinned;
    const items: MenuItem[] = [];
    if (organise) {
      items.push(
        {
          label: pinned ? "Unpin" : "Pin to top",
          icon: <IconPin />,
          onSelect: () => void change(() => controller.library.setPinned(id, !pinned), pinned ? "Unpinned." : "Pinned to the top.", id),
        },
        {
          label: "Rename",
          icon: <IconPen />,
          onSelect: () => setSheet({ kind: "rename-session", target: t, auto: sessionTitle(t.session, hasReport(t.session)) }),
        },
        { label: "Move to category", icon: <IconFolder />, onSelect: () => setSheet({ kind: "move", target: t }) },
      );
    }
    items.push({ label: "Delete", icon: <IconTrash />, danger: true, onSelect: () => del.request(t) });
    return items;
  };

  const categoryMenu = (category: Category, count: number) => (
    <MenuButton
      className="library-group__more"
      label={`Options for the category ${category.name}`}
      items={[
        { label: "Rename category", icon: <IconPen />, onSelect: () => setSheet({ kind: "rename-category", category }) },
        {
          label: "Delete category",
          icon: <IconTrash />,
          danger: true,
          onSelect: () => setSheet({ kind: "delete-category", category, count }),
        },
      ]}
    >
      <IconMore />
    </MenuButton>
  );

  const rows = (list: SessionRecord[], pinnedRows = false) => (
    <SessionRows
      sessions={list}
      reports={history.reports}
      now={history.now}
      names={library.names}
      suffixes={suffixes}
      note={pinnedRows ? (s) => categoryOf(library, s.id)?.name ?? null : undefined}
      onOpen={(s) => void openSession(s)}
      actions={actions}
      onVisible={history.request}
    />
  );

  const total = sessions?.length ?? 0;
  const categories = library.categories;
  const pinnedCount = grouped?.pinned.length ?? 0;

  // A category deleted (here or on another device) while it was the filter: back to everything.
  const shown: Filter = filter === "all" || filter === "none" || categories.some((c) => c.id === filter) ? filter : "all";

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsed(next);
      return next;
    });

  // Search and the category filter: one flat list of what matches, newest first.
  const q = cleanName(query).toLocaleLowerCase();
  const narrowed = q !== "" || shown !== "all";
  const matches = (s: SessionRecord): boolean => {
    if (shown === "none" && categoryOf(library, s.id)) return false;
    if (shown !== "all" && shown !== "none" && library.placements[s.id] !== shown) return false;
    if (!q) return true;
    const topics = history.reports.get(s.id)?.topics.map((t) => t.title) ?? [];
    return [sessionTitle(s, hasReport(s), library.names), s.title ?? "", ...topics].join(" \u0000 ").toLocaleLowerCase().includes(q);
  };
  const results = narrowed && sessions ? sessions.filter(matches) : [];
  const resultsTitle = shown === "all" ? "Results" : shown === "none" ? "Uncategorised" : (categories.find((c) => c.id === shown)?.name ?? "Results");

  // The latest finished session and what its report says to go over.
  const latest = sessions?.find((s) => s.status === "analysed");
  const pickItems = latest ? toFix(history.reports.get(latest.id)) : [];

  return (
    <div className="library">
      {notices}
      <div className="library__head">
        <h1 ref={headingRef} tabIndex={-1}>
          Your sessions
        </h1>
        <button type="button" className="btn btn--brand library__new" data-opens="new" onClick={onNew}>
          <IconPlus />
          New session
        </button>
      </div>

      {sessions && total > 0 && <WeekSummary numbers={weekNumbers(sessions, history.reports, history.now)} />}

      {latest && pickItems.length > 0 && !narrowed && (
        <PickUp
          session={latest}
          title={sessionTitle(latest, true, library.names)}
          items={pickItems}
          now={history.now}
          onOpen={() => void openSession(latest)}
        />
      )}

      {sessions && (total > 0 || organise) && (
        <LibraryTools
          query={query}
          onQuery={setQuery}
          filter={shown}
          onFilter={setFilter}
          categories={total > 0 ? categories : []}
          search={total > 0}
          action={
            organise && (
              <button type="button" className="btn btn--outline library__add" onClick={() => setSheet({ kind: "new-category" })}>
                <IconFolderPlus />
                New category
              </button>
            )
          }
        />
      )}

      {sessions && total === 0 && (
        <section className="card library__empty" aria-labelledby={`${ids}-empty`}>
          <h2 id={`${ids}-empty`}>Your first session starts here</h2>
          <p className="small muted">
            {guest
              ? "Tap New session and explain a topic out loud. Without an account, sessions last until you close Rewise."
              : "Tap New session and explain a topic out loud. Every session and its report is kept here."}
          </p>
        </section>
      )}

      {narrowed && sessions && total > 0 && (
        <Group id={`${ids}-results`} title={resultsTitle} count={results.length}>
          {results.length > 0 ? (
            rows(results, true)
          ) : (
            <div className="library-group__empty">
              <p>{q ? `No sessions match “${cleanName(query)}”.` : "No sessions here yet."}</p>
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Show all sessions
              </button>
            </div>
          )}
        </Group>
      )}

      {!narrowed && grouped && pinnedCount > 0 && (
        <Group id={`${ids}-pinned`} title="Pinned" icon={<IconPin />} count={pinnedCount} collapsed={collapsed.has("pinned")} onToggle={() => toggle("pinned")}>
          {rows(grouped.pinned, true)}
        </Group>
      )}

      {!narrowed && grouped?.groups.map((g, i) => {
        if (!g.category) {
          if (g.sessions.length === 0) return null;
          const title = categories.length ? "Uncategorised" : pinnedCount ? "Other sessions" : "All sessions";
          return (
            <Group key="rest" id={`${ids}-rest`} title={title} count={g.sessions.length} collapsed={collapsed.has("rest")} onToggle={() => toggle("rest")}>
              {rows(g.sessions)}
            </Group>
          );
        }
        const inside = sessions?.filter((s) => library.placements[s.id] === g.category!.id).length ?? 0;
        return (
          <Group
            key={g.category.id}
            id={`${ids}-c${i}`}
            title={g.category.name}
            icon={<IconFolder />}
            count={g.sessions.length}
            menu={categoryMenu(g.category, inside)}
            collapsed={collapsed.has(g.category.id)}
            onToggle={() => toggle(g.category!.id)}
          >
            {g.sessions.length > 0 ? (
              rows(g.sessions)
            ) : (
              <p className="library-group__empty">
                {inside > 0 ? "Its sessions are pinned at the top." : "Nothing here yet. Use Move to category in a session's menu."}
              </p>
            )}
          </Group>
        );
      })}

      {sessions && total === 0 && <SamplePreview onOpen={() => controller.openSampleReport()} />}
      {/* After the first session (or once there are notes). Never for a guest: Rewise remembers nothing without an account. */}
      <MemoryCard visible={!guest && memory.loaded && (total > 0 || memory.items.length > 0)} />

      {sheet?.kind === "new-category" && (
        <NameSheet
          title="New category"
          label="Category name"
          hint="A subject, a class, a test: whatever helps you find your sessions."
          maxLength={CATEGORY_NAME_MAX}
          submitLabel={sheet.thenMove ? "Make it and move the session" : "Make category"}
          onClose={() => setSheet(null)}
          onSubmit={async (name) => {
            const category = await controller.library.addCategory(name);
            const target = sheet.thenMove;
            if (!target) {
              announce(`Category “${category.name}” made.`);
              return;
            }
            await controller.library.move(target.session.id, category.id);
            setFollow(target.session.id);
            announce(`Moved to ${category.name}.`);
          }}
        />
      )}
      {sheet?.kind === "rename-category" && (
        <NameSheet
          title="Rename category"
          label="Category name"
          initial={sheet.category.name}
          maxLength={CATEGORY_NAME_MAX}
          submitLabel="Save"
          onClose={() => setSheet(null)}
          onSubmit={async (name) => {
            await controller.library.renameCategory(sheet.category.id, name);
            announce("Category renamed.");
          }}
        />
      )}
      {sheet?.kind === "rename-session" && (
        <NameSheet
          title="Rename session"
          label="Session name"
          hint="Leave it empty to show the topics Rewise heard."
          initial={sheet.target.title}
          maxLength={SESSION_NAME_MAX}
          submitLabel="Save"
          onClose={() => setSheet(null)}
          onSubmit={async (value) => {
            const name = cleanName(value);
            // Its own topics again (or nothing): no name of its own, so it follows a re-check of its report.
            await controller.library.rename(sheet.target.session.id, name === sheet.auto ? null : name);
            announce("Session renamed.");
          }}
        />
      )}
      {sheet?.kind === "move" && (
        <MoveSheet
          sessionTitle={sheet.target.title}
          categories={categories}
          current={categoryOf(library, sheet.target.session.id)?.id ?? null}
          onClose={() => setSheet(null)}
          onNewCategory={() => setSheet({ kind: "new-category", thenMove: sheet.target })}
          onMove={(categoryId) => {
            const id = sheet.target.session.id;
            const name = categories.find((c) => c.id === categoryId)?.name ?? "Uncategorised";
            setSheet(null);
            void change(() => controller.library.move(id, categoryId), `Moved to ${name}.`, id);
          }}
        />
      )}
      {sheet?.kind === "delete-category" && (
        <DeleteCategorySheet
          category={sheet.category}
          count={sheet.count}
          onClose={() => setSheet(null)}
          onConfirm={() => {
            const { category } = sheet;
            setSheet(null);
            void change(async () => {
              await controller.library.deleteCategory(category.id);
              window.setTimeout(() => headingRef.current?.focus({ preventScroll: true }), 0);
            }, `Category “${category.name}” deleted. No session was deleted.`);
          }}
        />
      )}
      {del.sheet}
    </div>
  );
}

/**
 * A group of sessions under a quiet heading. With `onToggle` the heading is also a disclosure button (the WAI-ARIA
 * pattern: a button inside the heading, so the heading's name stays the group's name) that folds the group away.
 */
function Group({
  id,
  title,
  icon,
  count,
  menu,
  collapsed = false,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  icon?: ReactNode;
  count: number;
  menu?: ReactNode;
  collapsed?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  const body = `${id}-body`;
  return (
    <section className="library-group" aria-labelledby={id} data-collapsed={collapsed || undefined}>
      <div className="library-group__head">
        <h2 id={id} className="library-group__title">
          {onToggle ? (
            <button type="button" className="library-group__toggle" aria-expanded={!collapsed} aria-controls={body} onClick={onToggle}>
              <IconChevron className="library-group__chevron" />
              {icon && <span className="library-group__icon" aria-hidden="true">{icon}</span>}
              {title}
            </button>
          ) : (
            <span className="library-group__static">
              {icon && <span className="library-group__icon" aria-hidden="true">{icon}</span>}
              {title}
            </span>
          )}
        </h2>
        <span className="library-group__count">{countText(count)}</span>
        {menu}
      </div>
      <div id={body} hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

/** Before any session: a small live preview of the bundled sample report. */
function SamplePreview({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="preview-card" aria-label="See a sample report" onClick={onOpen}>
      <span className="preview-card__kicker">Sample report</span>
      <span className="preview-card__title">Photosynthesis</span>
      <span className="preview-card__band band--1">
        <span className="band-pill">Getting there</span>
        <span className="bar">
          <span className="bar__fill preview-card__fill" />
        </span>
      </span>
      <span className="preview-card__marks">
        <span className="preview-mark preview-mark--solid">
          <IconSolid />
          Glucose from carbon dioxide and water
        </span>
        <span className="preview-mark preview-mark--missed">
          <IconMissed />
          What chlorophyll does
        </span>
        <span className="preview-mark preview-mark--wrong">
          <IconWrong />
          Where the oxygen leaves the plant
        </span>
      </span>
      <span className="preview-card__cta">See a sample report</span>
    </button>
  );
}
