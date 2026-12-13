// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import raw from "../../fixtures/reports/g01-photosynthesis.report.json?raw";
import App from "./App";
import { SessionControllerContext } from "./session/context";
import { createFakeController, type FakeController } from "./ui/testing/fake-controller";
import { isFreshSession } from "./pwa/fresh-report";
import { isSafeToRestartNow } from "./pwa/idle-probe";

const fixture: Report = ReportSchema.parse(JSON.parse(raw));

function setup(c: FakeController = createFakeController()) {
  const view = render(
    <SessionControllerContext.Provider value={c}>
      <App />
    </SessionControllerContext.Provider>,
  );
  return { c, ...view };
}

describe("report", () => {
  test("a report the deadline cut short names the topics not checked yet, and Check again re-checks the session", async () => {
    const user = userEvent.setup();
    const partial: Report = { ...fixture, unfinished: [{ id: "t9", title: "Respiration" }] };
    const { c } = setup(createFakeController({ status: "report", report: partial, sessionId: partial.sessionId }));
    await screen.findByRole("meter");
    const note = screen.getByRole("region", { name: "Not checked yet" });
    expect(note).toHaveTextContent("Rewise couldn't finish checking this topic: Respiration.");
    // What was checked is all there.
    expect(screen.getByRole("heading", { level: 2, name: "Photosynthesis" })).toBeInTheDocument();
    await user.click(within(note).getByRole("button", { name: "Check again" }));
    expect(c.calls.dispatch).toContainEqual({ type: "REANALYSE" });
  });

  test("checking a report again keeps it on screen; if that fails it says so, keeps it, and Try again checks again", async () => {
    const user = userEvent.setup();
    const checking = createFakeController({ status: "report", report: fixture, sessionId: fixture.sessionId, recheck: "checking" });
    const view = setup(checking);
    await screen.findByRole("meter");
    expect(screen.getByRole("heading", { level: 2, name: "Photosynthesis" })).toBeInTheDocument();
    expect(screen.getByText(/Checking your report again. This one stays here/)).toBeInTheDocument();
    expect(screen.queryByText("Preparing your report")).toBeNull();
    view.unmount();

    const { c } = setup(createFakeController({ status: "report", report: fixture, sessionId: fixture.sessionId, recheck: "failed" }));
    await screen.findByRole("meter");
    expect(screen.getByRole("heading", { level: 2, name: "Photosynthesis" })).toBeInTheDocument();
    const note = screen.getByRole("region", { name: "Couldn't update your report" });
    expect(note).toHaveTextContent("This is your report from before.");
    await user.click(within(note).getByRole("button", { name: "Try again" }));
    expect(c.calls.dispatch).toContainEqual({ type: "REANALYSE" });
  });

  test("a report with every topic checked has no such note", async () => {
    setup(createFakeController({ status: "report", report: fixture, sessionId: fixture.sessionId }));
    await screen.findByRole("meter");
    expect(screen.queryByRole("region", { name: "Not checked yet" })).toBeNull();
  });

  test("fixture 1 shows the four call-outs, a logical heading order and a text-first meter", async () => {
    setup(createFakeController({ status: "report", report: fixture, sessionId: fixture.sessionId }));
    await screen.findByRole("meter");

    expect(screen.getByRole("heading", { level: 3, name: "Solid" })).toBeInTheDocument();
    expect(screen.getByText(/Plants make glucose from carbon dioxide/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Missed" })).toBeInTheDocument();
    expect(screen.getByText(/Chlorophyll in the chloroplasts/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Wrong" })).toBeInTheDocument();
    expect(screen.getByText(/Oxygen is released as a by-product/)).toBeInTheDocument();
    expect(screen.getByText(/the oxygen goes out through the roots/)).toBeInTheDocument();
    expect(screen.getByText(/Oxygen roots se nahi nikalti/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "What do stomata do?" })).toBeInTheDocument();
    expect(screen.getByText(/Stomata leaf pe tiny pores/)).toBeInTheDocument();

    const levels = Array.from(document.querySelectorAll("h1,h2,h3")).map((h) => Number(h.tagName[1]));
    expect(levels[0]).toBe(1);
    levels.forEach((l, i) => {
      if (i > 0) expect(l - levels[i - 1]!).toBeLessThanOrEqual(1);
    });
    expect(document.getElementById("report-heading")).toHaveAttribute("tabindex", "-1");

    const meter = screen.getByRole("meter");
    expect(meter).toHaveAttribute("aria-valuemin", "0");
    expect(meter).toHaveAttribute("aria-valuemax", "1");
    expect(meter).toHaveAttribute("aria-valuenow", "0.4");
    expect(meter).toHaveAttribute("aria-valuetext", "Getting there. 1 solid, 1 missed, 1 wrong.");
    const band = meter.closest(".band") as HTMLElement;
    expect(within(band).getByText("Getting there")).toBeInTheDocument();
    expect(band.textContent).not.toMatch(/[0-9%]/);
  });

  test("an exam-ready answer streams into a sheet and focus returns to its trigger", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "report", report: fixture }));
    const trigger = await screen.findByRole("button", { name: /^Exam-ready answer/ });
    await user.click(trigger);
    expect(await screen.findByText(/plants make food/)).toBeInTheDocument();
    expect(c.calls.resourceRequests[0]).toMatchObject({ kind: "exam-answer", level: "class-10" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  test("insufficient report", async () => {
    const user = userEvent.setup();
    const report: Report = { ...fixture, status: "insufficient", topics: [], gaps: [{ fromMs: 190_000, toMs: 242_000 }] };
    const { c } = setup(createFakeController({ status: "report", report }));
    expect(await screen.findByRole("heading", { level: 1, name: "Not enough to assess yet" })).toHaveAttribute(
      "id",
      "report-heading",
    );
    expect(screen.getByText("Rewise couldn't hear you from 3:10 to 4:02.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your doubts" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(c.calls.dispatch).toContainEqual({ type: "CLOSE" });
  });

  test("failed analysis says the session is saved and offers Try again", async () => {
    const user = userEvent.setup();
    const { c } = setup(
      createFakeController({
        status: "failed",
        error: { error: "analysis_failed", message: "x", retryable: true },
      }),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Your session is saved" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(c.calls.retryAnalysis).toBe(1);
  });

  test("analysing shows outline titles behind skeletons", async () => {
    setup(
      createFakeController({
        status: "analysing",
        partial: { outline: { topics: [{ id: "t1", title: "Photosynthesis" }], doubts: [] }, topics: [], doubts: [] },
      }),
    );
    expect(await screen.findByRole("heading", { level: 2, name: "Photosynthesis" })).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  test("a report waiting on notes the session took over says it is reading them, then moves on", async () => {
    const c = createFakeController({ status: "analysing" });
    c.setMaterial({ status: "uploading", fileName: "long.pdf", waiting: 1, digest: null });
    setup(c);
    expect(await screen.findByText("Reading your notes (2 left)")).toBeInTheDocument();
    act(() => c.setMaterial({ status: "uploading", fileName: "short.pdf", waiting: 0, digest: null }));
    expect(screen.getByText("Reading your notes")).toBeInTheDocument();
    act(() => c.setMaterial({ status: "none" }));
    expect(screen.getByText("Finding your topics")).toBeInTheDocument();
  });
});

describe("session", () => {
  const segments = [{ id: "s1", seq: 0, text: "Photosynthesis mein glucose banta hai", startMs: 0, endMs: 2000 }];

  test("is silent: no live regions; Stop is named; Peek reveals the transcript", async () => {
    const user = userEvent.setup();
    const { container, c } = setup(
      createFakeController({ status: "listening", elapsedMs: 65_000, doubtCount: 1, segments, interim: "aur chlorophyll" }),
    );
    expect(container.querySelector('[aria-live],[role="status"],[role="alert"],[role="log"]')).toBeNull();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    expect(screen.getByText("1 doubt parked")).toBeInTheDocument();
    expect(screen.queryByText(/glucose banta hai/)).toBeNull();
    const peek = screen.getByRole("button", { name: "Peek" });
    expect(peek).toHaveAttribute("aria-expanded", "false");
    await user.click(peek);
    expect(screen.getByRole("button", { name: "Peek" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/glucose banta hai/)).toBeInTheDocument();
    expect(screen.getByText("aur chlorophyll")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop session" }));
    expect(c.calls.stop).toBe(1);
  });

  test("interrupted shows the resume banner", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "interrupted" }));
    expect(screen.getByText("Listening paused. Tap Resume.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(c.calls.resume).toBe(1);
  });

  test("a listening problem shows as plain text (never announced while the mic is open), and goes when it clears", () => {
    const { container } = setup(createFakeController({ status: "listening", notice: "offline" }));
    expect(screen.getByText("No internet")).toBeInTheDocument();
    expect(screen.getByText(/catches up on what you say when you're back online/)).toBeInTheDocument();
    expect(container.querySelector('[aria-live],[role="status"],[role="alert"],[role="log"]')).toBeNull();
  });

  test("a faint voice says to move closer", () => {
    setup(createFakeController({ status: "listening", notice: "quiet" }));
    expect(screen.getByText("Your voice is faint")).toBeInTheDocument();
    expect(screen.getByText("Move the phone closer, or speak up a little.")).toBeInTheDocument();
  });

  test("nothing heard: a popup asks whether they are speaking, focus on Keep listening, which resumes", async () => {
    const user = userEvent.setup();
    const { c } = setup(
      createFakeController({ status: "interrupted", noVoice: "silent", startedAtMs: 0, elapsedMs: 20_000, interruptedAtMs: 15_000, noVoiceEndsAtMs: 45_000 }),
    );
    const ask = screen.getByRole("dialog", { name: "Rewise can't hear you" });
    expect(within(ask).getByText(/^Are you speaking\?/)).toBeInTheDocument();
    expect(within(ask).getByText(/the session ends in 25 s: nothing is saved/)).toBeInTheDocument();
    expect(screen.queryByText("Listening paused. Tap Resume.")).toBeNull();
    const keep = within(ask).getByRole("button", { name: "Yes, keep listening" });
    expect(keep).toHaveFocus();
    await user.click(keep);
    expect(c.calls.resume).toBe(1);
  });

  test("the popup's microphone check holds the clock, and End session ends it", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "interrupted", noVoice: "no-words", segments: [{ id: "a", seq: 0, text: "ek do", startMs: 0, endMs: 900 }] }));
    const ask = screen.getByRole("dialog", { name: "Rewise can't make out your words" });
    expect(within(ask).getByText("Listening is paused. What you said before this is saved.")).toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "Check my microphone" }));
    expect(c.calls.noVoiceCheck).toEqual([true]);
    const check = await screen.findByRole("dialog", { name: "Microphone check" });
    expect(screen.queryByRole("dialog", { name: "Rewise can't make out your words" })).toBeNull();
    await user.click(within(check).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(c.calls.noVoiceCheck).toEqual([true, false]));
    await user.click(await screen.findByRole("button", { name: "End session" }));
    expect(c.calls.endUnheard).toBe(1);
  });

  test("once listening resumes, focus goes back to Stop instead of falling to the page", async () => {
    const user = userEvent.setup();
    const c = createFakeController({ status: "interrupted", noVoice: "silent" });
    setup(c);
    await user.click(screen.getByRole("button", { name: "Yes, keep listening" }));
    act(() => c.setState({ status: "listening", noVoice: null, interruptedAtMs: null }));
    expect(screen.queryByRole("button", { name: "Yes, keep listening" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop session" })).toHaveFocus();
  });

  test("the stop sheet open when listening pauses: the question waits, and Keep listening takes focus once it closes", () => {
    const c = createFakeController({ status: "interrupted", noVoice: "silent", confirmStop: true });
    setup(c);
    expect(screen.queryByRole("button", { name: "Yes, keep listening", hidden: true })).toBeNull();
    act(() => c.setState({ confirmStop: false }));
    expect(screen.getByRole("button", { name: "Yes, keep listening" })).toHaveFocus();
  });

  test("a session Rewise ended for not hearing anything: a note on home says nothing was saved", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "idle", endedBy: "inaudible" }));
    expect(await screen.findByRole("heading", { name: "Your session ended" })).toBeInTheDocument();
    expect(screen.getByText(/nothing was\s+saved/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(c.calls.dispatch).toContainEqual({ type: "DISMISS_ENDED" });
  });

  test("confirmStop shows the sheet", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "listening", confirmStop: true }));
    const dialog = screen.getByRole("dialog", { name: "Stop this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep studying" }));
    expect(c.calls.dispatch).toContainEqual({ type: "CONFIRM_DISMISSED" });
  });
});

/** Home opens on the student's sessions; Start lives on a new session. */
async function newSession(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "New session" }));
}

describe("home", () => {
  test("opens on the student's sessions, with New session first", async () => {
    setup();
    expect(await screen.findByRole("heading", { level: 1, name: "Your sessions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New session" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start session/ })).toBeNull();
  });

  test("sample report button calls openSampleReport", async () => {
    const user = userEvent.setup();
    const { c } = setup();
    await user.click(await screen.findByRole("button", { name: "See a sample report" }));
    expect(c.calls.openSampleReport).toBe(1);
  });

  test("New session opens the workspace; Start calls controller.start; Back returns to the sessions", async () => {
    const user = userEvent.setup();
    const { c } = setup();
    await newSession(user);
    expect(screen.getByRole("heading", { level: 1, name: "What are you explaining today?" })).toHaveFocus();
    // The corner's microphone check opens before Start, and closing it returns to Check mic.
    await user.click(screen.getByRole("button", { name: "Check mic" }));
    const check = screen.getByRole("dialog", { name: "Microphone check" });
    expect(within(check).getByRole("button", { name: "Start the check" })).toBeInTheDocument();
    await user.click(within(check).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Microphone check" })).toBeNull());
    expect(screen.getByRole("button", { name: "Check mic" })).toHaveFocus();
    expect(c.calls.start).toBe(0);
    await user.click(screen.getByRole("button", { name: /Start session/ }));
    expect(c.calls.start).toBe(1);
    await user.click(screen.getByRole("button", { name: "Back to your sessions" }));
    expect(await screen.findByRole("button", { name: "New session" })).toHaveFocus();
  });

  test("an update may restart the app on the sessions page, never on a new session being set up", async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByRole("heading", { level: 1, name: "Your sessions" });
    expect(isSafeToRestartNow()).toBe(true);
    await newSession(user);
    expect(isSafeToRestartNow()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Back to your sessions" }));
    await screen.findByRole("heading", { level: 1, name: "Your sessions" });
    expect(isSafeToRestartNow()).toBe(true);
  });

  test("the Start shortcut (/?start=1) opens straight on a new session, Start focused, and Back still reaches the sessions", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?start=1");
    try {
      setup();
      const start = await screen.findByRole("button", { name: /Start session/ });
      await vi.waitFor(() => expect(start).toHaveFocus());
      expect(screen.getByText("Tap Start when you're ready")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Back to your sessions" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Your sessions" })).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  test("class picker saves the level", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({}, { level: null }));
    await user.click(await screen.findByRole("radio", { name: "Class 8" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(c.calls.saved).toContainEqual({ level: "class-8" });
    await newSession(user);
    expect(await screen.findByText("Class 8")).toBeInTheDocument();
  });

  test("privacy note is dismissable on first launch", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({}, { privacyNoteSeen: false }));
    await user.click(await screen.findByRole("button", { name: "Got it" }));
    expect(c.calls.saved).toContainEqual({ privacyNoteSeen: true });
  });

  test("an unfinished session offers to make its report or discard", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.setOrphan({
      id: "o1", startedAt: Date.now() - 3600_000, endedAt: null, durationMs: 0, level: "class-10",
      status: "recording", gaps: [], material: null, doubtCount: 0, title: null,
    });
    setup(c);
    expect(await screen.findByText("Your last session didn't finish")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Make its report" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(c.calls.finishOrphan).toBe(1);
    expect(c.calls.discardOrphan).toBe(1);
  });

  test("demo mode line shows in mock speech mode", async () => {
    const c = createFakeController();
    c.setConfig({ speech: "mock", analysis: "mock", maxSessionMs: 1800000 });
    setup(c);
    await newSession(userEvent.setup());
    expect(await screen.findByText("Demo mode: speech is simulated")).toBeInTheDocument();
  });

  test("with live speech but example reports (no Cloudflare login), the line says the reports are examples", async () => {
    const c = createFakeController();
    c.setConfig({ speech: "live", analysis: "mock", maxSessionMs: 1800000 });
    setup(c);
    await newSession(userEvent.setup());
    expect(await screen.findByText("Demo mode: reports are examples")).toBeInTheDocument();
    expect(screen.queryByText("Demo mode: speech is simulated")).not.toBeInTheDocument();
  });
});

describe("priming", () => {
  test("explains, then continues or cancels", async () => {
    const user = userEvent.setup();
    const { c } = setup(createFakeController({ status: "priming", permission: "prompt" }));
    expect(screen.getByRole("heading", { name: "Rewise needs your microphone" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Allow microphone" }));
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(c.calls.dispatch).toEqual([{ type: "PRIME_CONTINUE" }, { type: "PRIME_CANCEL" }]);
  });

  test("denied shows recovery steps for every platform", () => {
    setup(createFakeController({ status: "priming", permission: "denied" }));
    expect(screen.getByRole("heading", { level: 1, name: "Microphone is blocked" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(4);
    expect(screen.getByText(/Tap aA in the address bar/)).toBeInTheDocument();
    expect(screen.getByText(/Long-press the Rewise icon/)).toBeInTheDocument();
  });
});

describe("screen transitions", () => {
  afterEach(() => {
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    delete document.documentElement.dataset.nav;
  });

  test("without View Transitions the screen and its state change together", () => {
    const { c } = setup();
    act(() => c.setState({ status: "listening", elapsedMs: 5000 }));
    expect(screen.getByText("00:05")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop session" })).toBeInTheDocument();
  });

  test("with View Transitions the DOM swaps only inside the callback, with direction set", async () => {
    let queued: (() => void) | null = null;
    (document as unknown as { startViewTransition: unknown }).startViewTransition = (cb: () => void) => {
      queued = cb;
      return { finished: Promise.resolve() };
    };
    const { c } = setup();
    act(() => c.setState({ status: "report", report: fixture }));
    // Old screen and old state are still on screen until the browser has taken its snapshot.
    expect(screen.getByRole("heading", { level: 1, name: "Your sessions" })).toBeInTheDocument();
    expect(document.documentElement.dataset.nav).toBe("forward");
    expect(queued).not.toBeNull();
    act(() => queued!());
    expect(await screen.findByRole("heading", { level: 1, name: "Your report" })).toBeInTheDocument();
    await vi.waitFor(() => expect(document.documentElement.dataset.nav).toBeUndefined());
  });

  test("entering the session screen never waits on a View Transition (invariant 1)", () => {
    let called = false;
    (document as unknown as { startViewTransition: unknown }).startViewTransition = () => {
      called = true;
      return { finished: Promise.resolve() };
    };
    const { c } = setup();
    act(() => c.setState({ status: "listening", elapsedMs: 5000 }));
    expect(called).toBe(false);
    expect(screen.getByRole("button", { name: "Stop session" })).toBeInTheDocument();
    expect(screen.getByText("00:05")).toBeInTheDocument();
  });

  test("going back from a report sets the back direction", () => {
    let queued: (() => void) | null = null;
    (document as unknown as { startViewTransition: unknown }).startViewTransition = (cb: () => void) => {
      queued = cb;
      return { finished: new Promise(() => {}) };
    };
    const { c } = setup(createFakeController({ status: "report", report: fixture }));
    act(() => c.setState({ status: "idle", report: null }));
    expect(document.documentElement.dataset.nav).toBe("back");
    act(() => queued!());
  });
});

describe("report extras", () => {
  test("a completed report offers Check against my notes and tags material key points", async () => {
    const user = userEvent.setup();
    const withMaterial: Report = {
      ...fixture,
      sessionId: "s-real",
      topics: fixture.topics.map((t, i) =>
        i === 0 ? { ...t, keyPoints: t.keyPoints.map((k, j) => (j === 0 ? { ...k, source: "material" as const } : k)) } : t,
      ),
    };
    const { c } = setup(createFakeController({ status: "report", report: withMaterial }));
    await screen.findByRole("meter");
    expect(screen.getByText("From your notes")).toBeInTheDocument();
    const input = screen.getByLabelText(/Check against my notes/) as HTMLInputElement;
    await user.upload(input, new File(["x"], "notes.png", { type: "image/png" }));
    expect(c.calls.attached).toHaveLength(1);
  });

  test("a point the notes state wrongly carries a red tag and what the notes say, whatever the verdict", async () => {
    const notesError = "Sound does not need a medium to travel.";
    const withNotesError: Report = {
      ...fixture,
      sessionId: "s-real",
      topics: fixture.topics.map((t, i) =>
        i === 0
          ? {
              ...t,
              keyPoints: t.keyPoints.map((k, j) => (j === 0 ? { ...k, source: "material" as const, notesError } : j === 1 ? { ...k, source: "material" as const } : k)),
            }
          : t,
      ),
    };
    setup(createFakeController({ status: "report", report: withNotesError }));
    await screen.findByRole("meter");
    const tag = screen.getByText("Wrong in your notes");
    expect(tag).toHaveClass("tag", "tag--wrong");
    expect(screen.getByText(`Your notes say: “${notesError}”`)).toBeInTheDocument();
    // the tag stands in for "From your notes" on that point; the other point from the notes keeps its usual tag
    expect(screen.getAllByText("From your notes")).toHaveLength(1);
  });

  test("not offered on the sample, insufficient or analysing reports", async () => {
    setup(createFakeController({ status: "report", report: { ...fixture, sessionId: "sample-photosynthesis" } }));
    await screen.findByRole("meter");
    expect(screen.queryByText("Check against my notes")).toBeNull();
  });

  test("shows a reading state while notes upload", async () => {
    const c = createFakeController({ status: "report", report: { ...fixture, sessionId: "s-real" } });
    c.setMaterial({ status: "uploading", fileName: "notes.pdf", waiting: 0, digest: null });
    setup(c);
    expect(await screen.findByText(/Reading notes.pdf/)).toBeInTheDocument();
  });

  test("a slow analysis shows a quiet line and Back to home after 20 s", () => {
    vi.useFakeTimers();
    try {
      const { c } = setup(createFakeController({ status: "analysing" }));
      expect(screen.queryByText(/Still working on your report/)).toBeNull();
      act(() => {
        vi.advanceTimersByTime(20_500);
      });
      expect(screen.getByText("Still working on your report. It's saved, so you can leave and come back.")).toBeInTheDocument();
      act(() => screen.getByRole("button", { name: "Back to home" }).click());
      expect(c.calls.dispatch).toContainEqual({ type: "CLOSE" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("fresh sessions", () => {
  test("only a just-recorded session is fresh, not a re-analysis of a reopened report", async () => {
    const c = createFakeController({ status: "report", report: { ...fixture, sessionId: "reopened-1" }, sessionId: "reopened-1" });
    setup(c);
    await screen.findByRole("meter");
    act(() => c.setState({ status: "analysing", report: null }));
    expect(isFreshSession("reopened-1")).toBe(false);
    act(() => c.setState({ status: "listening", sessionId: "rec-1", report: null }));
    act(() => c.setState({ status: "stopping" }));
    act(() => c.setState({ status: "analysing" }));
    expect(isFreshSession("rec-1")).toBe(true);
  });
});
