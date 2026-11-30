import { useId, useMemo, useState, type ReactNode, type RefObject } from "react";
import { CATEGORY_NAME_MAX, SESSION_NAME_MAX, type Category } from "@shared/library";
import type { SessionRecord } from "@shared/storage";
import { categoryOf, cleanName, groupSessions } from "../../../core/library";
import { useLibrary, useMemory, useSessionController } from "../../session/context";
import { announce } from "../announce";
import { MenuButton, type MenuItem } from "../Menu";
import { IconFolder, IconFolderPlus, IconMissed, IconMore, IconPen, IconPin, IconPlus, IconSolid, IconTrash, IconWrong } from "../icons";
import { SessionRows, sessionTitle, uniqueSuffixes, type SessionTarget } from "../history/SessionList";
import { useDeleteSession } from "../history/useDeleteSession";
import { useSessionHistory } from "../history/useSessionHistory";
import { UpdateReady } from "../install/UpdateReady";
import { MemoryCard } from "../memory/MemoryCards";
import { DeleteCategorySheet, MoveSheet, NameSheet, messageOf } from "./LibrarySheets";

type OpenSheet =
  | { kind: "new-category"; thenMove?: SessionTarget }
  | { kind: "rename-category"; category: Category }
  | { kind: "delete-category"; category: Category; count: number }
  | { kind: "rename-session"; target: SessionTarget; auto: string }
  | { kind: "move"; target: SessionTarget };

const countText = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);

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
   * focus is gone: focus follows the session to its new place, once React has drawn it.
   */
  const setFollow = (sessionId: string) =>
    window.setTimeout(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>("li[data-session-id]")).find((li) => li.dataset.sessionId === sessionId);
      row?.querySelector<HTMLElement>(".session-row__more")?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    }, 0);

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

      {sessions && (organise || total > 0) && (
        <div className="library__bar">
          <p className="library__count">{total > 0 ? countText(total) : "No sessions yet"}</p>
          {organise && (
            <button type="button" className="btn btn--quiet library__add" onClick={() => setSheet({ kind: "new-category" })}>
              <IconFolderPlus />
              New category
            </button>
          )}
        </div>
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

      {grouped && pinnedCount > 0 && (
        <Group id={`${ids}-pinned`} title="Pinned" count={pinnedCount}>
          {rows(grouped.pinned, true)}
        </Group>
      )}

      {grouped?.groups.map((g, i) => {
        if (!g.category) {
          if (g.sessions.length === 0) return null;
          // Without categories or pins the list needs no heading of its own.
          if (categories.length === 0 && pinnedCount === 0) return <div key="all">{rows(g.sessions)}</div>;
          return (
            <Group key="rest" id={`${ids}-rest`} title={categories.length ? "Uncategorised" : "Other sessions"} count={g.sessions.length}>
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
            count={g.sessions.length}
            menu={categoryMenu(g.category, inside)}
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
      <UpdateReady />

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

function Group({ id, title, count, menu, children }: { id: string; title: string; count: number; menu?: ReactNode; children: ReactNode }) {
  return (
    <section className="library-group" aria-labelledby={id}>
      <div className="library-group__head">
        <h2 id={id} className="library-group__title">
          {title}
        </h2>
        <span className="library-group__count">{countText(count)}</span>
        {menu}
      </div>
      {children}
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
