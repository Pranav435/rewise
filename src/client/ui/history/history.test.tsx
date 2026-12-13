// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LibraryError } from "@shared/library";
import { combineMaterials } from "@shared/material";
import { ReportSchema, type Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import raw from "../../../../fixtures/reports/g01-photosynthesis.report.json?raw";
import { SessionControllerContext } from "../../session/context";
import HomeScreen from "../HomeScreen";
import { currentHomeView, installNavigation, type Navigation } from "../navigation";
import { createFakeController, type FakeController } from "../testing/fake-controller";
import { bandNames, formatDuration, formatWhen } from "./format";

const fixture: Report = ReportSchema.parse(JSON.parse(raw));
const NOW = new Date(2026, 10, 27, 19, 45).getTime();
/** Every session row on the page, in the order shown (pinned, categories, then the rest). */
const rows = () => Array.from(document.querySelectorAll<HTMLElement>("li[data-session-id]"));
const findRows = () => waitFor(() => {
  const r = rows();
  if (r.length === 0) throw new Error("no rows yet");
  return r;
});
/** A group of sessions by its heading. */
const group = (name: string) => screen.getByRole("heading", { level: 2, name }).closest("section")!;
const at = (daysAgo: number, h = 19, m = 40) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

function rec(id: string, startedAt: number, patch: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    startedAt,
    endedAt: startedAt + 180_000,
    durationMs: 180_000,
    level: "class-10",
    status: "analysed",
    gaps: [],
    material: null,
    doubtCount: 0,
    title: "Photosynthesis",
    ...patch,
  };
}

let nav: Navigation;
let c: FakeController;

function setup(records: SessionRecord[], reports: Record<string, Report> = {}) {
  c = createFakeController();
  c.setHistory(records);
  c.history.getReport = async (id) => reports[id] ?? null;
  const view = render(
    <SessionControllerContext.Provider value={c}>
      <HomeScreen />
    </SessionControllerContext.Provider>,
  );
  return view;
}

/** Opens a session's ⋯ menu (by its row's title) and picks an item. */
async function pick(user: ReturnType<typeof userEvent.setup>, rowTitle: string, item: string) {
  const row = rows().find((r) => r.textContent?.includes(rowTitle))!;
  await user.click(within(row).getByRole("button", { name: /^Options for the session/ }));
  await user.click(screen.getByRole("menuitem", { name: item }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const live = document.createElement("div");
  live.id = "rewise-announcer";
  document.body.append(live);
  nav = installNavigation({ getStatus: () => "idle", dispatch: () => undefined });
});
afterEach(() => {
  nav.dispose();
  vi.useRealTimers();
  document.getElementById("rewise-announcer")?.remove();
});

describe("format", () => {
  test("when: Today, Yesterday, then a date (year only when it differs)", () => {
    expect(formatWhen(at(0), NOW)).toMatch(/^Today, /);
    expect(formatWhen(at(1), NOW)).toMatch(/^Yesterday, /);
    expect(formatWhen(at(20), NOW)).toMatch(/^[\w ]+, /);
    expect(formatWhen(at(20), NOW)).not.toMatch(/2026/);
    expect(formatWhen(new Date(2025, 0, 5, 8, 0).getTime(), NOW)).toMatch(/2025/);
  });
  test("duration is whole minutes, never a percentage", () => {
    expect(formatDuration(20_000)).toBe("Under 1 min");
    expect(formatDuration(8 * 60_000 + 20_000)).toBe("8 min");
  });
  test("a non-finite timestamp reads as Unknown time and never throws; durations guard NaN", () => {
    expect(formatWhen(Number.NaN, NOW)).toBe("Unknown time");
    expect(formatWhen(Infinity, NOW)).toBe("Unknown time");
    expect(formatWhen(8.64e15 + 1, NOW)).toBe("Unknown time");
    expect(formatDuration(Number.NaN)).toBe("Under 1 min");
  });
  test("band names are distinct text in topic order", () => {
    const t = fixture.topics[0]!;
    const r: Report = {
      ...fixture,
      topics: [t, { ...t, id: "b", band: 3 }, { ...t, id: "c", band: t.band }],
    };
    expect(bandNames(r)).toEqual(["Getting there", "Exam ready"]);
    expect(bandNames(null)).toEqual([]);
  });
});

describe("Your sessions: where the app opens", () => {
  test("with no sessions: the heading, New session, a first-session card and the sample report; no rows", async () => {
    setup([]);
    expect(await screen.findByRole("button", { name: "See a sample report" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Your sessions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New session" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your first session starts here" })).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });

  test("every session, newest first, with when, minutes, class, title and band names; no numbers", async () => {
    const records = [
      rec("a", at(0), { title: "Photosynthesis" }),
      rec("b", at(1), { title: "Respiration", level: "class-9" }),
      rec("c", at(9), { title: "Nutrition" }),
      rec("d", at(10), { title: "Oldest" }),
    ];
    setup(records, { a: fixture, b: fixture, c: fixture, d: fixture });
    const list = await findRows();
    expect(list).toHaveLength(4);
    expect(list[0]).toHaveTextContent(/^Photosynthesis.*Today, .*3 min · Class 10/);
    expect(list[1]).toHaveTextContent(/^Respiration.*Yesterday, .*Class 9/);
    expect(list[3]).toHaveTextContent("Oldest");
    expect(group("All sessions")).toHaveTextContent("4 sessions");
    await waitFor(() => expect(list[0]).toHaveTextContent("Getting there"));
    // How it went is a bar and band names: never a number.
    expect(list[0]!.querySelector(".level-bar")).not.toBeNull();
    expect(list[0]!.textContent).not.toMatch(/%|0\.\d/);
    expect(screen.queryByRole("button", { name: "See a sample report" })).toBeNull();
    expect(screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent)).not.toContain("Uncategorised");
  });

  test("the last 7 days: sessions, time spent explaining and doubts parked; older sessions are not counted", async () => {
    setup(
      [
        rec("a", at(0), { durationMs: 10 * 60_000, doubtCount: 2 }),
        rec("b", at(3), { durationMs: 25 * 60_000, doubtCount: 0 }),
        rec("c", at(9), { durationMs: 60 * 60_000, doubtCount: 5 }),
      ],
      { a: { ...fixture, doubts: [] } },
    );
    const week = (await screen.findByRole("heading", { name: "Last 7 days" })).closest("section")!;
    // The report's doubts are the final word once read: "a" has none in its report.
    await waitFor(() => expect(within(week).getByText("Doubts parked").nextElementSibling).toHaveTextContent("0"));
    expect(within(week).getByText("Sessions").nextElementSibling).toHaveTextContent("2");
    expect(within(week).getByText("Spent explaining").nextElementSibling).toHaveTextContent("35 min");
  });

  test("pick up where you left off: the latest session and what its report marked missed or wrong, then open it", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Photosynthesis" }), rec("b", at(1))], { a: fixture, b: fixture });
    const card = (await screen.findByRole("heading", { name: "Pick up where you left off" })).closest("section")!;
    expect(card).toHaveTextContent("Photosynthesis");
    const items = within(card).getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(3);
    expect(items[0]).toHaveTextContent(/^(Missed|Wrong): /);
    // The whole card is the button's tap area; it is still the one button.
    expect(within(card).getAllByRole("button")).toHaveLength(1);
    expect(within(card).getByRole("button", { name: "Open the report" })).toHaveClass("pickup__open");
    await user.click(within(card).getByRole("button", { name: "Open the report" }));
    await waitFor(() => expect(c.calls.dispatch[0]).toMatchObject({ type: "OPEN_REPORT", report: { sessionId: fixture.sessionId } }));
  });

  test("search finds sessions by name and by topic; nothing found offers the way back", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Ohm's law" }), rec("b", at(1), { title: "Photosynthesis" })], {
      a: { ...fixture, sessionId: "a", topics: [{ ...fixture.topics[0]!, title: "Current and resistance" }] },
      b: fixture,
    });
    await findRows();
    const search = screen.getByRole("searchbox", { name: "Search your sessions" });
    await user.type(search, "resist"); // a topic, not in the name
    expect(group("Results")).toHaveTextContent("1 session");
    expect(rows().map((r) => r.dataset.sessionId)).toEqual(["a"]);
    // The pick-up card steps aside while searching.
    expect(screen.queryByRole("heading", { name: "Pick up where you left off" })).toBeNull();
    await user.clear(search);
    await user.type(search, "zzz");
    expect(screen.getByText("No sessions match “zzz”.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all sessions" }));
    expect(search).toHaveValue("");
    expect(rows()).toHaveLength(2);
  });

  test("with categories, a filter shows one category at a time", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Ohm's law" }), rec("b", at(1), { title: "Photosynthesis" })], { a: fixture, b: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { a: "c1" } });
    await findRows();
    const show = screen.getByRole("group", { name: "Show" });
    expect(within(show).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Physics", "Uncategorised"]);
    expect(within(show).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(show).getByRole("button", { name: "Physics" }));
    expect(rows().map((r) => r.dataset.sessionId)).toEqual(["a"]);
    await user.click(within(show).getByRole("button", { name: "Uncategorised" }));
    expect(rows().map((r) => r.dataset.sessionId)).toEqual(["b"]);
  });

  test("a group's heading folds it away and back, and the fold is remembered on this device", async () => {
    const user = userEvent.setup();
    try {
      setup([rec("a", at(0))], { a: fixture });
      c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { a: "c1" } });
      // The fold button, not the filter button of the same name.
      const toggle = (await screen.findAllByRole("button", { name: "Physics" })).find((b) => b.hasAttribute("aria-expanded"))!;
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeVisible();
      expect(localStorage.getItem("rewise:library-collapsed")).toBe('["c1"]');
      await user.click(toggle);
      expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeVisible();
    } finally {
      localStorage.removeItem("rewise:library-collapsed");
    }
  });

  test("tapping a row with a report dispatches OPEN_REPORT with it", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0)), rec("b", at(1), { title: "Respiration" })], {
      a: fixture,
      b: { ...fixture, sessionId: "b" },
    });
    await user.click(await screen.findByRole("button", { name: /Respiration/ }));
    await waitFor(() => expect(c.calls.dispatch).toHaveLength(1));
    expect(c.calls.dispatch[0]).toMatchObject({ type: "OPEN_REPORT", report: { sessionId: "b" } });
  });

  test("a pending session says why; its only button is its options", async () => {
    setup([rec("p", at(0), { status: "pending-analysis", title: null })]);
    const row = (await findRows())[0]!;
    expect(row).toHaveTextContent("Report pending");
    expect(row).toHaveTextContent("Rewise will make this report when you're online.");
    expect(within(row).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Options for the session from Today, /),
    ]);
  });

  test("the list is re-read when history changes", async () => {
    setup([rec("a", at(0))], { a: fixture });
    await findRows();
    act(() => c.setHistory([rec("n", at(0), { title: "Brand new" }), rec("a", at(0))]));
    expect(await screen.findByText("Brand new")).toBeInTheDocument();
  });

  test("New session opens the workspace with Start; Back and the back gesture return to the sessions", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    await user.click(await screen.findByRole("button", { name: "New session" }));
    expect(currentHomeView()).toBe("new");
    expect(screen.getByRole("heading", { level: 1, name: "What are you explaining today?" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Start session" })).toBeInTheDocument();
    expect(rows()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Back to your sessions" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "New session" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "New session" }));
    act(() => window.dispatchEvent(new PopStateEvent("popstate")));
    expect(await screen.findByRole("heading", { level: 1, name: "Your sessions" })).toBeInTheDocument();
  });
});

describe("a session's options", () => {
  test("the menu offers Pin to top, Rename, Move to category and Delete; Escape closes it and returns focus", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    await findRows();
    const more = screen.getByRole("button", { name: /^Options for the session from Today, / });
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pin to top", "Rename", "Move to category", "Delete"]);
    expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: "Rename" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(more).toHaveFocus();
  });

  test("delete: confirm sheet; Keep it changes nothing and returns focus to the options", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0)), rec("b", at(1))], { a: fixture, b: fixture });
    await findRows();
    const more = screen.getAllByRole("button", { name: /^Options for the session from Today, / })[0]!;
    await user.click(more);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this session?" });
    expect(dialog).toHaveTextContent("Its transcript and report are removed from this phone.");
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(c.calls.deleted).toEqual([]);
    expect(more).toHaveFocus();
  });

  test("delete: confirming removes the row, announces, and focuses the heading", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Gone soon" }), rec("b", at(1))], { a: fixture, b: fixture });
    await findRows();
    await pick(user, "Gone soon", "Delete");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(c.calls.deleted).toEqual(["a"]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Your sessions" })).toHaveFocus());
    await waitFor(() => expect(document.getElementById("rewise-announcer")).toHaveTextContent("Session deleted."));
  });

  test("deleting the last session returns to the first-session card and the sample report", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    await findRows();
    await pick(user, "Photosynthesis", "Delete");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("button", { name: "See a sample report" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Your sessions" })).toHaveFocus());
  });

  test("pin to top: the session moves to Pinned, focus follows it; unpin puts it back", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Newest" }), rec("b", at(1), { title: "Older" })], { a: fixture, b: fixture });
    await findRows();
    await pick(user, "Older", "Pin to top");
    const pinned = await waitFor(() => group("Pinned"));
    expect(within(pinned).getAllByRole("listitem").map((li) => li.dataset.sessionId)).toEqual(["b"]);
    expect(rows().map((r) => r.dataset.sessionId)).toEqual(["b", "a"]);
    await waitFor(() => expect(within(pinned).getByRole("button", { name: /^Options for the session/ })).toHaveFocus());
    expect(group("Other sessions")).toHaveTextContent("Newest");
    await waitFor(() => expect(document.getElementById("rewise-announcer")).toHaveTextContent("Pinned to the top."));

    await pick(user, "Older", "Unpin");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Pinned" })).toBeNull());
    expect(rows().map((r) => r.dataset.sessionId)).toEqual(["a", "b"]);
  });

  test("rename: the student's name shows instead of the topics; an empty name goes back to them", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Photosynthesis" })], { a: fixture });
    await findRows();
    await pick(user, "Photosynthesis", "Rename");
    const dialog = screen.getByRole("dialog", { name: "Rename session" });
    const field = within(dialog).getByLabelText("Session name");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue("Photosynthesis");
    await user.clear(field);
    await user.type(field, "Revision before the unit test");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(rows()[0]).toHaveTextContent("Revision before the unit test");
    expect(c.library.get().library.names).toEqual({ a: "Revision before the unit test" });

    await pick(user, "Revision before the unit test", "Rename");
    await user.clear(screen.getByLabelText("Session name"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Photosynthesis"));
    expect(c.library.get().library.names).toEqual({});
  });
});

describe("categories", () => {
  test("New category makes an empty group; moving a session puts it there; the rest are Uncategorised", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Ohm's law" }), rec("b", at(1), { title: "Photosynthesis" })], { a: fixture, b: fixture });
    await findRows();
    await user.click(screen.getByRole("button", { name: "New category" }));
    const dialog = screen.getByRole("dialog", { name: "New category" });
    await user.type(within(dialog).getByLabelText("Category name"), "  Physics ");
    await user.click(within(dialog).getByRole("button", { name: "Make category" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(group("Physics")).toHaveTextContent("0 sessions");
    expect(group("Physics")).toHaveTextContent("Nothing here yet.");
    expect(group("Uncategorised")).toHaveTextContent("2 sessions");

    await pick(user, "Ohm's law", "Move to category");
    const move = screen.getByRole("dialog", { name: "Move to a category" });
    expect(within(move).getByRole("button", { name: /Uncategorised/ })).toHaveAttribute("aria-current", "true");
    await user.click(within(move).getByRole("button", { name: "Physics" }));
    await waitFor(() => expect(within(group("Physics")).getAllByRole("listitem")).toHaveLength(1));
    expect(group("Physics")).toHaveTextContent("Ohm's law");
    expect(group("Uncategorised")).toHaveTextContent("1 session");
    await waitFor(() => expect(within(group("Physics")).getByRole("button", { name: /^Options for the session/ })).toHaveFocus());
    await waitFor(() => expect(document.getElementById("rewise-announcer")).toHaveTextContent("Moved to Physics."));
  });

  test("focus follows a moved session only if the student has not moved on: it never takes focus back from a field", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Photosynthesis" })], { a: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }] });
    await findRows();
    await pick(user, "Photosynthesis", "Pin to top");
    // Straight to the search field, before the pinned row has been drawn and focused (two frames).
    const search = screen.getByRole("searchbox", { name: "Search your sessions" });
    search.focus();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Pinned" })).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 100));
    expect(search).toHaveFocus();
  });

  test("a category can be made from Move and the session goes straight into it", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Photosynthesis" })], { a: fixture });
    await findRows();
    await pick(user, "Photosynthesis", "Move to category");
    await user.click(within(screen.getByRole("dialog", { name: "Move to a category" })).getByRole("button", { name: "New category" }));
    const dialog = screen.getByRole("dialog", { name: "New category" });
    await user.type(within(dialog).getByLabelText("Category name"), "Biology");
    await user.click(within(dialog).getByRole("button", { name: "Make it and move the session" }));
    await waitFor(() => expect(group("Biology")).toHaveTextContent("Photosynthesis"));
    expect(screen.queryByRole("heading", { name: "Uncategorised" })).toBeNull();
  });

  test("a name already used is refused under the field, and the sheet stays open", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }] });
    await findRows();
    await user.click(screen.getByRole("button", { name: "New category" }));
    const field = screen.getByLabelText("Category name");
    await user.type(field, "physics");
    await user.click(screen.getByRole("button", { name: "Make category" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You already have a category called “physics”.");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("dialog", { name: "New category" })).toBeInTheDocument();
  });

  test("a failed save says so and changes nothing", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    await findRows();
    c.libraryError = new LibraryError("Rewise couldn't save that. Try again.");
    await pick(user, "Photosynthesis", "Pin to top");
    await waitFor(() => expect(document.getElementById("rewise-announcer")).toHaveTextContent("Rewise couldn't save that. Try again."));
    expect(screen.queryByRole("heading", { name: "Pinned" })).toBeNull();
  });

  test("rename a category from its menu", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { a: "c1" } });
    await findRows();
    await user.click(screen.getByRole("button", { name: "Options for the category Physics" }));
    await user.click(screen.getByRole("menuitem", { name: "Rename category" }));
    const field = screen.getByLabelText("Category name");
    expect(field).toHaveValue("Physics");
    await user.clear(field);
    await user.type(field, "Physics (Class 10)");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Physics (Class 10)" })).toBeInTheDocument();
  });

  test("deleting a category asks first and keeps its sessions, now uncategorised", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Ohm's law" }), rec("b", at(1))], { a: fixture, b: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { a: "c1" } });
    await findRows();
    await user.click(screen.getByRole("button", { name: "Options for the category Physics" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete category" }));
    const dialog = screen.getByRole("dialog", { name: "Delete “Physics”?" });
    expect(dialog).toHaveTextContent("Its 1 session moves to Uncategorised. No session is deleted.");
    await user.click(within(dialog).getByRole("button", { name: "Delete category" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Physics" })).toBeNull());
    expect(rows()).toHaveLength(2);
    expect(c.calls.deleted).toEqual([]);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Your sessions" })).toHaveFocus());
  });

  test("a pinned session shows its category; deleting a session forgets its pin and place", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Ohm's law" }), rec("b", at(1))], { a: fixture, b: fixture });
    c.setLibrary({ categories: [{ id: "c1", name: "Physics", createdAt: 1 }], placements: { a: "c1" }, pinned: { a: 5 } });
    const pinned = await waitFor(() => group("Pinned"));
    expect(pinned).toHaveTextContent(/Class 10 · Physics/);
    expect(group("Physics")).toHaveTextContent("Its sessions are pinned at the top.");
    await pick(user, "Ohm's law", "Delete");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(c.library.get().library.pinned).toEqual({}));
    expect(c.library.get().library.placements).toEqual({});
  });
});

describe("break-ui: worst-case data", () => {
  test("same-minute sessions get unique option names, across groups too", async () => {
    setup([rec("a", at(0)), rec("b", at(0)), rec("c", at(0))]);
    c.setLibrary({ pinned: { b: 1 } });
    await findRows();
    const names = screen.getAllByRole("button", { name: /^Options for the session/ }).map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toMatch(/\(1 of 3\)$/);
  });

  test("same-minute, same-title sessions get unique open names too", async () => {
    setup([rec("a", at(0)), rec("b", at(0))], { a: fixture, b: fixture });
    await findRows();
    const names = screen.getAllByRole("button", { name: /Photosynthesis/ }).map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toMatch(/\(1 of 2\)$/);
  });

  test("200 sessions, very long and Devanagari titles, a 6-topic report: renders, wraps, nothing is truncated in the DOM", async () => {
    const long = "Photosynthesis".repeat(40);
    const hindi = "प्रकाश संश्लेषण और पौधों में श्वसन की प्रक्रिया का विस्तृत वर्णन";
    const six: Report = {
      ...fixture,
      topics: Array.from({ length: 6 }, (_, i) => ({
        ...fixture.topics[0]!,
        id: `t${i}`,
        band: (i % 4) as 0 | 1 | 2 | 3,
      })),
    };
    const records = Array.from({ length: 200 }, (_, i) =>
      rec(`s${i}`, at(0) - i * 3_600_000, {
        title: i === 0 ? long : i === 1 ? hindi : `Topic ${i}`,
        status: i % 7 === 3 ? "pending-analysis" : "analysed",
        durationMs: i === 2 ? 20_000 : 9_000_000,
      }),
    );
    setup(records, Object.fromEntries(records.map((r) => [r.id, six])));
    const list = await findRows();
    expect(list).toHaveLength(200);
    expect(list[0]).toHaveTextContent(long);
    expect(list[1]).toHaveTextContent(hindi);
    // every band appears once, as text, for the six-topic report
    await waitFor(() =>
      expect(
        within(list[1]!)
          .getAllByText(/^(Starting out|Getting there|Strong|Exam ready)$/)
          .map((el) => el.textContent),
      ).toEqual(["Starting out", "Getting there", "Strong", "Exam ready"]),
    );
    // No inline fixed widths that could overflow; wrapping is by stylesheet (checked in e2e at 360 px).
    for (const el of document.querySelectorAll<HTMLElement>(".session-row *")) expect(el.style.width).toBe("");
  });
});

describe("review fixes", () => {
  test("a pending re-analysis keeps its old report reachable and says it is updating", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { status: "pending-analysis" })], { a: fixture });
    const open = await screen.findByRole("button", { name: /Photosynthesis/ });
    expect(open).toHaveTextContent("Updating report…");
    await user.click(open);
    await waitFor(() => expect(c.calls.dispatch[0]).toMatchObject({ type: "OPEN_REPORT" }));
  });

  test("a re-analysed session shows fresh band names after the history notification", async () => {
    const reports: Record<string, Report> = { a: fixture };
    setup([rec("a", at(0), { endedAt: 5 })], reports);
    const row = (await findRows())[0]!;
    await waitFor(() => expect(row).toHaveTextContent("Getting there"));
    const topic = fixture.topics[0]!;
    reports.a = { ...fixture, topics: [{ ...topic, band: 3 }] };
    act(() => c.setHistory([rec("a", at(0), { endedAt: 99 })]));
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Exam ready"));
    expect(rows()[0]).not.toHaveTextContent("Getting there");
  });

  test("Session deleted is not announced while listening", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0), { title: "Gone soon" }), rec("b", at(1))], { a: fixture, b: fixture });
    await findRows();
    await pick(user, "Gone soon", "Delete");
    c.setState({ status: "listening" });
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(c.calls.deleted).toEqual(["a"]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(document.getElementById("rewise-announcer")).toBeEmptyDOMElement();
  });

  test("a failed link offers Try another link; a failed file still offers Try another file", async () => {
    const user = userEvent.setup();
    setup([]);
    await user.click(await screen.findByRole("button", { name: "New session" }));
    act(() => c.setMaterial({ status: "error", fileName: "https://example.com/a", message: "That link can't be opened.", digest: null }));
    expect(await screen.findByRole("button", { name: "Try another link" })).toBeInTheDocument();
    expect(screen.queryByText("Try another file")).toBeNull();
    act(() => c.setMaterial({ status: "error", fileName: "notes.pdf", message: "Unreadable.", digest: null }));
    expect(await screen.findByText("Try another file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add link" })).toBeInTheDocument();
  });

  test("several notes: the picker takes many files, and each note is listed with its own Remove", async () => {
    const user = userEvent.setup();
    setup([]);
    await user.click(await screen.findByRole("button", { name: "New session" }));
    const input = document.getElementById("notes-file") as HTMLInputElement;
    expect(input.multiple).toBe(true);
    await user.upload(input, [new File(["x"], "a.pdf", { type: "application/pdf" }), new File(["x"], "b.png", { type: "image/png" })]);
    expect(c.calls.attached.map((f) => f.name)).toEqual(["a.pdf", "b.png"]);

    const note = (id: string, kind: "pdf" | "link", fileName: string) => ({ id, kind, fileName, title: fileName, topics: [], facts: [], pages: null });
    act(() => c.setMaterial({ status: "ready", digest: combineMaterials([note("m-a", "pdf", "a.pdf"), note("m-b", "link", "Stomata page")])! }));
    const list = await screen.findByRole("list", { name: "2 notes attached" });
    expect(within(list).getByText("a.pdf")).toBeInTheDocument();
    expect(within(list).getByText("From a link")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2 notes attached" })).toBeInTheDocument();
    expect(screen.getByText("Add another photo or PDF")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove a.pdf" }));
    expect(c.calls.removedMaterial).toEqual(["m-a"]);

    act(() => c.setMaterial({ status: "uploading", fileName: "c.pdf", waiting: 2, digest: null }));
    expect(await screen.findByText(/Reading c\.pdf… 2 more after this\./)).toBeInTheDocument();
  });

  test("every row reserves its band-name line so rows do not shift when bands load", async () => {
    setup([rec("a", at(0))], { a: fixture });
    const row = (await findRows())[0]!;
    const line = row.querySelector<HTMLElement>(".session-row__bands")!;
    expect(line).not.toBeNull();
    expect(line.style.minHeight).not.toBe("");
  });

  test("reports load in batches of 20: never more than 20 reads in flight, and only visible rows when scrolling is observed", async () => {
    const records = Array.from({ length: 200 }, (_, i) => rec(`s${i}`, at(0) - i * 3_600_000));
    let active = 0;
    let peak = 0;
    const reads: string[] = [];
    const observed = new Map<Element, true>();
    let fire!: (els: Element[]) => void;
    class FakeIO {
      constructor(cb: (e: Array<{ isIntersecting: boolean; target: Element }>) => void) {
        fire = (els) => cb(els.map((target) => ({ isIntersecting: true, target })));
      }
      observe = (el: Element) => void observed.set(el, true);
      unobserve = (el: Element) => void observed.delete(el);
      disconnect = () => observed.clear();
    }
    vi.stubGlobal("IntersectionObserver", FakeIO);
    try {
      c = createFakeController();
      c.setHistory(records);
      c.history.getReport = async (id) => {
        reads.push(id);
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return fixture;
      };
      render(
        <SessionControllerContext.Provider value={c}>
          <HomeScreen />
        </SessionControllerContext.Provider>,
      );
      await findRows();
      await waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(20));
      await new Promise((r) => setTimeout(r, 50));
      expect(reads.length).toBe(20); // the first batch only; the other rows have not scrolled into view
      act(() => fire([...observed.keys()].slice(100, 110)));
      await waitFor(() => expect(reads.length).toBe(30));
      expect(peak).toBeLessThanOrEqual(20);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
