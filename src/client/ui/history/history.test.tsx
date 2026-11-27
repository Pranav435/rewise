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
    const row = (await screen.findAllByRole("listitem"))[0]!;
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
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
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
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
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
    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3); // home shows 3
    expect(rows[0]).toHaveTextContent(long);
    expect(rows[1]).toHaveTextContent(hindi);
    // every band appears once, as text, for the six-topic report
    await waitFor(() => expect(rows[1]).toHaveTextContent("Starting out · Getting there · Strong · Exam ready"));
    await userEvent.setup().click(screen.getByRole("button", { name: "See all sessions" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(200);
    // No inline fixed widths that could overflow; wrapping is by stylesheet (checked in e2e at 360 px).
    for (const el of document.querySelectorAll<HTMLElement>(".session-row *")) expect(el.style.width).toBe("");
  });
});
