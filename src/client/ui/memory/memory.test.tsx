// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { EMPTY_STUDY_PROFILE } from "@shared/account";
import type { Memory } from "@shared/memory";
import { ReportSchema, type Report } from "@shared/report";
import type { SessionRecord } from "@shared/storage";
import raw from "../../../../fixtures/reports/g01-photosynthesis.report.json?raw";
import { AccountContext, type AccountSnapshot, type AccountStore } from "../../account/store";
import { SessionControllerContext } from "../../session/context";
import HomeScreen from "../HomeScreen";
import ReportScreen from "../ReportScreen";
import { createFakeController, type FakeController } from "../testing/fake-controller";
import { LearnedCard } from "./MemoryCards";
import { closeHomePage, currentHomePage } from "../navigation";
import { MemoryPage } from "./MemoryPage";
import { mixPercents, mixSentence, sessionsBehind } from "./how-you-speak";

const fixture: Report = { ...ReportSchema.parse(JSON.parse(raw)), sessionId: "s-now" };

const note = (id: string, patch: Partial<Memory> = {}): Memory => ({
  id,
  kind: "speaking",
  text: `Note ${id}`,
  source: "learned",
  sessionIds: ["s-old"],
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

let c: FakeController;
beforeEach(() => {
  c = createFakeController();
  document.body.innerHTML = '<div id="rewise-announcer"></div>';
});
afterEach(() => {
  act(() => {
    while (currentHomePage()) closeHomePage();
  });
});

const mount = (ui: React.ReactNode) => render(<SessionControllerContext.Provider value={c}>{ui}</SessionControllerContext.Provider>);

function Page() {
  const ref = useRef<HTMLHeadingElement>(null);
  return <MemoryPage headingRef={ref} />;
}

describe("How you speak", () => {
  test("puts the measured mix into words that add up to 100%", () => {
    expect(mixSentence({ words: 300, mix: [{ lang: "hi", share: 0.58 }, { lang: "en", share: 0.42 }] })).toBe("You study in a mix: about 60% Hindi and 40% English.");
    expect(mixSentence({ words: 300, mix: [{ lang: "mr", share: 0.52 }, { lang: "hi", share: 0.27 }, { lang: "en", share: 0.21 }] })).toBe(
      "You study in a mix: about 55% Marathi, 25% Hindi and 20% English.",
    );
    expect(mixSentence({ words: 300, mix: [{ lang: "en", share: 1 }] })).toBe("You study in English.");
    const odd = mixPercents({ words: 300, mix: [{ lang: "ta", share: 0.36 }, { lang: "en", share: 0.33 }, { lang: "hi", share: 0.31 }] });
    expect(odd.reduce((n, r) => n + r.percent, 0)).toBe(100);
  });

  test("counts the sessions behind what was learned, not the student's own notes", () => {
    expect(sessionsBehind([note("a", { sessionIds: ["1", "2"] }), note("b", { sessionIds: ["2", "3"] }), note("c", { source: "student", kind: "told", sessionIds: [] })])).toBe(3);
  });

  test("the page shows the mix, where it comes from, and that Rewise borrows their words once it knows some", () => {
    c.setMemory({
      items: [note("w", { kind: "words", text: 'You say "basically" before you explain.', sessionIds: ["1", "2", "3", "4"] })],
      usualMix: { language: { words: 400, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] }, sessions: 5 },
    });
    mount(<Page />);
    const card = screen.getByRole("region", { name: "How you speak" });
    expect(within(card).getByText("You study in a mix: about 60% Hindi and 40% English.")).toBeInTheDocument();
    expect(card).toHaveTextContent(
      "Measured from your last 5 sessions. Rewise writes your answers, gap fixes and recaps in the same mix, in your own words where it can. What it knows about you comes from 4 sessions; the more you study out loud, the more its help sounds like you.",
    );
    const learned = screen.getByRole("region", { name: "What Rewise has learned" });
    expect(within(learned).getByRole("heading", { level: 3, name: "Words you use" })).toBeInTheDocument();
    expect(within(learned).getByText("From 4 sessions")).toBeInTheDocument();
  });

  test("hidden with nothing measured yet, and while memory is off", () => {
    c.setMemory({ items: [], usualMix: { sessions: 0 } });
    const { unmount } = mount(<Page />);
    expect(screen.queryByRole("region", { name: "How you speak" })).not.toBeInTheDocument();
    unmount();
    c.setMemory({ enabled: false, usualMix: { language: { words: 400, mix: [{ lang: "en", share: 1 }] }, sessions: 2 } });
    mount(<Page />);
    expect(screen.queryByRole("region", { name: "How you speak" })).not.toBeInTheDocument();
  });

  test("one language, one session, nothing learned yet", () => {
    c.setMemory({ items: [], usualMix: { language: { words: 80, mix: [{ lang: "en", share: 1 }] }, sessions: 1 } });
    mount(<Page />);
    const card = screen.getByRole("region", { name: "How you speak" });
    expect(card).toHaveTextContent("You study in English.");
    expect(card).toHaveTextContent("Measured from your last session. Rewise writes your answers, gap fixes and recaps in the same mix. The more you study out loud");
  });
});

describe("MemoryPage", () => {
  test("groups what was learned by kind, apart from the student's own, each with a uniquely named Forget button", () => {
    c.setMemory({ items: [
        note("a", { kind: "interests", text: "You use cricket in your examples.", sessionIds: ["1", "2", "3"] }),
        note("b", { kind: "told", source: "student", sessionIds: [], text: "I'm preparing for the boards." }),
      ],
    });
    mount(<Page />);
    expect(screen.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toBeInTheDocument();
    const learned = screen.getByRole("region", { name: "What Rewise has learned" });
    expect(within(learned).getByText("1 memory, from your sessions")).toBeInTheDocument();
    expect(within(learned).getByRole("heading", { level: 3, name: "Your world" })).toBeInTheDocument();
    expect(within(learned).getByText("From 3 sessions")).toBeInTheDocument();
    expect(within(learned).queryByText("I'm preparing for the boards.")).toBeNull();
    const told = screen.getByRole("region", { name: "What you told Rewise" });
    expect(within(told).getByText("You added this")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Forget: You use cricket in your examples." })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Learn from my sessions" })).toBeChecked();
  });

  test("says where the notes are kept: this phone, or the account when signed in", () => {
    const { unmount } = mount(<Page />);
    expect(screen.getByText(/stays on this phone/)).toBeInTheDocument();
    unmount();
    const signedIn: AccountSnapshot = {
      mode: "signed-in",
      session: { user: { id: "u1", email: "a@example.com", name: "A", avatarUrl: null, methods: ["password"], createdAt: 1 }, profile: EMPTY_STUDY_PROFILE },
      signInOutcome: null,
    };
    const store = { get: () => signedIn, subscribe: () => () => undefined } as unknown as AccountStore;
    render(
      <AccountContext.Provider value={store}>
        <SessionControllerContext.Provider value={c}>
          <Page />
        </SessionControllerContext.Provider>
      </AccountContext.Provider>,
    );
    expect(screen.getByText(/saved to your account, so it follows you/)).toBeInTheDocument();
    expect(screen.queryByText(/stays on this phone/)).toBeNull();
  });

  test("forgetting a note moves focus to the next one, and to its card's heading when none is left", async () => {
    const user = userEvent.setup();
    c.setMemory({ items: [note("a", { text: "First." }), note("b", { text: "Second." })] });
    mount(<Page />);
    await user.click(screen.getByRole("button", { name: "Forget: First." }));
    expect(c.calls.forgotten).toEqual(["a"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Forget: Second." })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Forget: Second." }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "What Rewise has learned" })).toHaveFocus());
    expect(screen.getByText(/After your next session/)).toBeInTheDocument();
  });

  test("the switch turns memory off and says what that means", async () => {
    const user = userEvent.setup();
    mount(<Page />);
    await user.click(screen.getByRole("switch", { name: "Learn from my sessions" }));
    expect(c.calls.memoryEnabled).toEqual([false]);
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(screen.getByText(/isn't learning anything new or using what it remembers/)).toBeInTheDocument();
  });

  test("adds a note in the student's words, and shows the controller's refusal as an alert", async () => {
    const user = userEvent.setup();
    mount(<Page />);
    const field = screen.getByRole("textbox", { name: "Tell Rewise something about how you study" });
    await user.type(field, "I learn best with diagrams");
    await user.click(screen.getByRole("button", { name: "Remember this" }));
    expect(c.calls.memoriesAdded).toEqual(["I learn best with diagrams"]);
    expect(field).toHaveValue("");
    expect(within(screen.getByRole("region", { name: "What you told Rewise" })).getByText("I learn best with diagrams")).toBeInTheDocument();

    c.memory.add = async () => {
      throw new Error("Rewise already remembers that.");
    };
    await user.type(field, "again");
    await user.click(screen.getByRole("button", { name: "Remember this" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Rewise already remembers that.");
    expect(field).toHaveAttribute("aria-invalid", "true");
  });

  test("a full set of your own keeps the field usable and focused; the refusal explains why", async () => {
    const user = userEvent.setup();
    c.setMemory({ items: Array.from({ length: 8 }, (_, i) => note(`t${i}`, { kind: "told", source: "student", sessionIds: [], text: `Mine ${i}` })) });
    c.memory.add = async () => {
      throw new Error("You can add up to 8 of your own. Forget one to add another.");
    };
    mount(<Page />);
    const field = screen.getByRole("textbox", { name: "Tell Rewise something about how you study" });
    expect(field).toBeEnabled();
    expect(field).toHaveAccessibleDescription("You've added 8 of your own. Forget one to add another.");
    await user.type(field, "one more{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("You can add up to 8 of your own.");
    expect(field).toHaveFocus();
  });

  test("Forget everything asks first, lands on the safe choice, and can be kept or confirmed", async () => {
    const user = userEvent.setup();
    c.setMemory({ items: [note("a"), note("b")] });
    mount(<Page />);
    await user.click(screen.getByRole("button", { name: "Forget everything" }));
    expect(screen.getByRole("group", { name: "Forget all 2 memories? This can't be undone." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep them" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Keep them" }));
    expect(screen.getByRole("button", { name: "Forget everything" })).toHaveFocus();
    expect(c.calls.forgotAll).toBe(0);
    await user.click(screen.getByRole("button", { name: "Forget everything" }));
    await user.click(screen.getByRole("button", { name: "Forget all" }));
    expect(c.calls.forgotAll).toBe(1);
    // The card goes with the memories; the page heading takes focus.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toHaveFocus());
    expect(screen.queryByRole("heading", { name: "Forget everything" })).toBeNull();
  });
});

describe("LearnedCard (end of a report)", () => {
  test("lists what this session taught, New or Seen again", () => {
    c.setMemory({ items: [note("a", { sessionIds: ["s-now"], text: "Fresh one." }), note("b", { sessionIds: ["s-old", "s-now"], text: "Old one." }), note("c", { text: "Elsewhere." })],
      learning: { "s-now": "done" },
    });
    mount(<LearnedCard sessionId="s-now" />);
    expect(screen.getByRole("heading", { name: "What Rewise learned" })).toBeInTheDocument();
    expect(screen.getByText("Fresh one.")).toBeInTheDocument();
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Seen again, in 2 sessions")).toBeInTheDocument();
    expect(screen.queryByText("Elsewhere.")).toBeNull();
  });

  test.each([
    ["learning", "Working out what this session shows about you."],
    ["waiting", "Rewise will learn from this session when you're back online."],
    ["failed", "Rewise couldn't learn from this session. It will try again later."],
    ["done", "Nothing new to remember this time."],
  ] as const)("says what is happening while %s", (state, text) => {
    c.setMemory({ learning: { "s-now": state } });
    mount(<LearnedCard sessionId="s-now" />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  test("hidden for the sample, an old report with nothing learned, and when memory is off", () => {
    c.setMemory({ learning: { "sample-x": "done" } });
    const { container, rerender } = mount(<LearnedCard sessionId="sample-x" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SessionControllerContext.Provider value={c}><LearnedCard sessionId="s-old-report" /></SessionControllerContext.Provider>);
    expect(container).toBeEmptyDOMElement();
    c.setMemory({ enabled: false, items: [note("a", { sessionIds: ["s-now"] })], learning: { "s-now": "done" } });
    rerender(<SessionControllerContext.Provider value={c}><LearnedCard sessionId="s-now" /></SessionControllerContext.Provider>);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("from the report", () => {
  test("See everything Rewise knows closes the report onto the memory page", async () => {
    const user = userEvent.setup();
    c.setMemory({ items: [note("a", { sessionIds: ["s-now"] })], learning: { "s-now": "done" } });
    mount(<LearnedCard sessionId="s-now" />);
    await user.click(screen.getByRole("button", { name: "See everything Rewise knows" }));
    expect(c.calls.dispatch).toEqual([{ type: "CLOSE" }]);
    expect(currentHomePage()).toBe("memory");
  });
});

describe("on the report and home screens", () => {
  test("a topic studied before shows its last result under the band, and the report ends with what Rewise learned", async () => {
    c.setState({ status: "report", sessionId: "s-now", report: fixture });
    c.earlier = { t1: { sessionId: "s-old", startedAt: Date.now() - 86_400_000, band: 0, missed: [], wrong: [] } };
    c.setMemory({ items: [note("a", { sessionIds: ["s-now"], text: "You name inputs and outputs." })], learning: { "s-now": "done" } });
    mount(<ReportScreen />);
    expect(await screen.findByText("Last time, yesterday: Starting out")).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.at(-3)).toBe("What Rewise learned");
    expect(screen.getByText("You name inputs and outputs.")).toBeInTheDocument();
  });

  test("home shows a short memory card once there is a session; it opens the memory page, and Back returns to it", async () => {
    const user = userEvent.setup();
    const rec: SessionRecord = { id: "s1", startedAt: 1, endedAt: 2, durationMs: 1, level: "class-10", status: "analysed", gaps: [], material: null, doubtCount: 0, title: "Photosynthesis" };
    c.setMemory({ items: [note("a", { text: "A." }), note("b", { text: "B." }), note("c", { text: "C." }), note("d", { text: "D." })] });
    c.setHistory([rec]);
    mount(<HomeScreen />);
    const card = (await screen.findByRole("heading", { name: "What Rewise knows about you" })).closest("section")!;
    expect(within(card).getByText("Rewise remembers 4 things about how you talk, explain and study.")).toBeInTheDocument();
    expect(within(card).queryAllByRole("listitem")).toHaveLength(0);
    const open = within(card).getByRole("button", { name: "See what Rewise knows" });
    await user.click(open);
    expect(screen.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "See what Rewise knows" })).toHaveFocus();
  });

  test("home leaves the card out on a first launch with no sessions and no memories", async () => {
    mount(<HomeScreen />);
    await screen.findByRole("heading", { name: "What are you explaining today?" });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "What Rewise knows about you" })).toBeNull());
  });
});
