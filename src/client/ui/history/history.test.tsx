// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import raw from "../../../../fixtures/reports/g01-photosynthesis.report.json?raw";
import { SessionControllerContext } from "../../session/context";
import HomeScreen from "../HomeScreen";
import { installNavigation, type Navigation } from "../navigation";
import { createFakeController, type FakeController } from "../testing/fake-controller";
import { bandNames, formatDuration, formatWhen } from "./format";

const fixture: Report = ReportSchema.parse(JSON.parse(raw));
const NOW = new Date(2026, 10, 27, 19, 45).getTime();
/** The session rows. Study tools is a list on the same screen, so rows are counted inside the sessions list. */
const rows = () => within(document.querySelector<HTMLElement>(".session-list")!).getAllByRole("listitem");
const findRows = () => waitFor(() => rows());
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

describe("Your sessions on home", () => {
  test("shows the sample report entry and no list when there are no sessions", async () => {
    setup([]);
    expect(await screen.findByRole("button", { name: "See a sample report" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Your sessions" })).toBeNull();
  });

  test("lists the 3 newest, newest first, with when, minutes, title and band names; no numbers", async () => {
    const records = [
      rec("a", at(0), { title: "Photosynthesis" }),
      rec("b", at(1), { title: "Respiration" }),
      rec("c", at(9), { title: "Nutrition" }),
      rec("d", at(10), { title: "Oldest" }),
    ];
    setup(records, { a: fixture, b: fixture, c: fixture, d: fixture });
    const heading = await screen.findByRole("heading", { level: 2, name: "Your sessions" });
    const rows = within(heading.closest("section")!).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/^Today, .*3 min.*Photosynthesis/);
    expect(rows[1]).toHaveTextContent(/^Yesterday, /);
    expect(rows[2]).toHaveTextContent("Nutrition");
    expect(screen.queryByText("Oldest")).toBeNull();
    await waitFor(() => expect(rows[0]).toHaveTextContent("Getting there"));
    expect(rows[0]!.textContent).not.toMatch(/%|0\.\d/);
    expect(screen.queryByRole("button", { name: "See a sample report" })).toBeNull();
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

  test("a pending session says why and is not an open button", async () => {
    setup([rec("p", at(0), { status: "pending-analysis", title: null })]);
    const row = (await findRows())[0]!;
    expect(row).toHaveTextContent("Report pending");
    expect(row).toHaveTextContent("Rewise will make this report when you're online.");
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Delete"]);
  });

  test("a list is re-read when history changes", async () => {
    setup([rec("a", at(0))], { a: fixture });
    await screen.findByRole("heading", { name: "Your sessions" });
    act(() => c.setHistory([rec("n", at(0), { title: "Brand new" }), rec("a", at(0))]));
    expect(await screen.findByText("Brand new")).toBeInTheDocument();
  });

  test("see all appears only past three and opens the full list; Back and the back gesture return", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 5 }, (_, i) => rec(`s${i}`, at(i), { title: `Topic ${i}` }));
    const view = setup(many.slice(0, 3));
    await screen.findByRole("heading", { name: "Your sessions" });
    expect(screen.queryByRole("button", { name: "See all sessions" })).toBeNull();
    act(() => c.setHistory(many));
    await user.click(await screen.findByRole("button", { name: "See all sessions" }));

    const h1 = await screen.findByRole("heading", { level: 1, name: "Your sessions" });
    expect(h1).toHaveFocus();
    expect(rows()).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "See all sessions" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "See all sessions" }));
    await screen.findByRole("heading", { level: 1, name: "Your sessions" });
    act(() => window.dispatchEvent(new PopStateEvent("popstate")));
    expect(await screen.findByRole("button", { name: "Start session" })).toBeInTheDocument();
    view.unmount();
  });

  test("delete: separate named button, confirm sheet, Keep it changes nothing", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0)), rec("b", at(1))], { a: fixture, b: fixture });
    const del = await screen.findByRole("button", { name: /^Delete session from Today, / });
    await user.click(del);
    const dialog = screen.getByRole("dialog", { name: "Delete this session?" });
    expect(dialog).toHaveTextContent("Its transcript and report are removed from this phone.");
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(c.calls.deleted).toEqual([]);
    expect(del).toHaveFocus();
  });

  test("delete: confirming removes the row, announces, and focuses the list heading", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0)), rec("b", at(1))], { a: fixture, b: fixture });
    await user.click(await screen.findByRole("button", { name: /^Delete session from Today, / }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(c.calls.deleted).toEqual(["a"]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Your sessions" })).toHaveFocus());
    await waitFor(() => expect(document.getElementById("rewise-announcer")).toHaveTextContent("Session deleted."));
  });

  test("deleting the last session returns to the sample-report entry with focus on the Rewise heading", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0))], { a: fixture });
    await user.click(await screen.findByRole("button", { name: /^Delete session from/ }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("button", { name: "See a sample report" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Rewise" })).toHaveFocus());
  });
});

describe("break-ui: worst-case data", () => {
  test("same-minute sessions get unique delete names", async () => {
    setup([rec("a", at(0)), rec("b", at(0)), rec("c", at(0))]);
    await screen.findByRole("heading", { name: "Your sessions" });
    const names = screen.getAllByRole("button", { name: /^Delete session/ }).map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toMatch(/\(1 of 3\)$/);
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
    const rows = await findRows();
    expect(rows).toHaveLength(3); // home shows 3
    expect(rows[0]).toHaveTextContent(long);
    expect(rows[1]).toHaveTextContent(hindi);
    // every band appears once, as text, for the six-topic report
    await waitFor(() =>
      expect(
        within(rows[1]!)
          .getAllByText(/^(Starting out|Getting there|Strong|Exam ready)$/)
          .map((el) => el.textContent),
      ).toEqual(["Starting out", "Getting there", "Strong", "Exam ready"]),
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "See all sessions" }));
    expect(await findRows()).toHaveLength(200);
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
    await waitFor(() => expect(row).toHaveTextContent("Exam ready"));
    expect(row).not.toHaveTextContent("Getting there");
  });

  test("Session deleted is not announced while listening", async () => {
    const user = userEvent.setup();
    setup([rec("a", at(0)), rec("b", at(1))], { a: fixture, b: fixture });
    await user.click(await screen.findByRole("button", { name: /^Delete session from Today, / }));
    c.setState({ status: "listening" });
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(c.calls.deleted).toEqual(["a"]));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(document.getElementById("rewise-announcer")).toBeEmptyDOMElement();
  });

  test("same-minute, same-title sessions get unique open names too", async () => {
    setup([rec("a", at(0)), rec("b", at(0))], { a: fixture, b: fixture });
    await screen.findByRole("heading", { name: "Your sessions" });
    const names = screen.getAllByRole("button", { name: /Photosynthesis/ }).map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toMatch(/\(1 of 2\)$/);
  });

  test("a failed link offers Try another link; a failed file still offers Try another file", async () => {
    setup([]);
    await screen.findByRole("button", { name: "See a sample report" });
    act(() => c.setMaterial({ status: "error", fileName: "https://example.com/a", message: "That link can't be opened." }));
    expect(await screen.findByRole("button", { name: "Try another link" })).toBeInTheDocument();
    expect(screen.queryByText("Try another file")).toBeNull();
    act(() => c.setMaterial({ status: "error", fileName: "notes.pdf", message: "Unreadable." }));
    expect(await screen.findByText("Try another file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add link" })).toBeInTheDocument();
  });

  test("every row reserves its band-name line so rows do not shift when bands load", async () => {
    setup([rec("a", at(0))], { a: fixture });
    const row = (await findRows())[0]!;
    const line = row.querySelector<HTMLElement>(".session-row__bands")!;
    expect(line).not.toBeNull();
    expect(line.style.minHeight).not.toBe("");
  });

  test("reports load in batches of 20: never more than 20 reads in flight, and only visible rows when scrolling is observed", async () => {
    const user = userEvent.setup();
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
      setup(records);
      c.history.getReport = async (id) => {
        reads.push(id);
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return fixture;
      };
      c.setHistory(records);
      await user.click(await screen.findByRole("button", { name: "See all sessions" }));
      await screen.findByRole("heading", { level: 1, name: "Your sessions" });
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
