// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import raw from "../../../../fixtures/reports/g01-photosynthesis.report.json?raw";
import type { TutorEvent } from "@shared/api";
import { SessionControllerContext } from "../../session/context";
import type { SpokenSentence, TutorVoice, TutorVoiceEvents } from "../../talk/voice";
import ReportScreen from "../ReportScreen";
import { createFakeController, type FakeController } from "../testing/fake-controller";
import TalkSheet from "./TalkSheet";

const sample: Report = ReportSchema.parse(JSON.parse(raw));
const own: Report = { ...sample, sessionId: "own-session" };

const NO_VOICE = { kind: "none" } as const;

/** A voice that says each sentence at once (on the next tick), as a phone with no voice does. */
function quickVoice(): TutorVoice & { said: string[] } {
  let events: TutorVoiceEvents | null = null;
  let queue: SpokenSentence[] = [];
  let index = 0;
  let busy = false;
  const said: string[] = [];
  const next = () => {
    const s = queue.shift();
    if (!s) {
      busy = false;
      events?.onDrain();
      return;
    }
    busy = true;
    said.push(s.text);
    events?.onStart(index++);
    setTimeout(next, 0);
  };
  return {
    said,
    bind(e) {
      events = e;
      return () => {
        events = null;
      };
    },
    use: () => undefined,
    say(s) {
      queue.push(s);
      if (!busy) next();
    },
    stop() {
      queue = [];
      index = 0;
      busy = false;
    },
    warm: () => undefined,
    busy: () => busy || queue.length > 0,
    chime: () => undefined,
    status: () => NO_VOICE, // the same object every time, as React's external store needs
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

const PHONE_VOICE = { kind: "phone", lang: "en", download: null } as const;

/** A voice that can speak (the phone's), whose sentences end only when the test says so. */
function heldVoice(): TutorVoice & { said: string[]; finishAll(): void } {
  let events: TutorVoiceEvents | null = null;
  let queue: SpokenSentence[] = [];
  let index = 0;
  let playing = false;
  const said: string[] = [];
  const start = () => {
    playing = true;
    said.push(queue[0]!.text);
    events?.onStart(index++);
  };
  return {
    said,
    finishAll() {
      while (playing || queue.length) {
        queue.shift();
        playing = false;
        if (queue.length) start();
        else events?.onDrain();
      }
    },
    bind(e) {
      events = e;
      return () => {
        events = null;
      };
    },
    use: () => undefined,
    say(s) {
      queue.push(s);
      if (!playing) start();
    },
    stop() {
      queue = [];
      index = 0;
      playing = false;
    },
    warm: () => undefined,
    busy: () => playing || queue.length > 0,
    chime: () => undefined,
    status: () => PHONE_VOICE,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

const reply = (...texts: string[]): TutorEvent[] => [
  { type: "voice", lang: "en" },
  ...texts.map((t): TutorEvent => ({ type: "sentence", text: t, speech: t })),
  { type: "done" },
];

function mountSheet(c: FakeController, voice = quickVoice(), onClose: () => void = () => undefined) {
  const view = render(
    <SessionControllerContext.Provider value={c}>
      <TalkSheet report={own} onClose={onClose} voice={voice} />
    </SessionControllerContext.Provider>,
  );
  return { ...view, voice };
}

afterEach(() => {
  document.body.removeAttribute("inert");
});

describe("Talk it through sheet", () => {
  test("Rewise opens the conversation, and its words are on screen to read along", async () => {
    const c = createFakeController();
    c.tutorEvents = reply("Chalo, chlorophyll se shuru karein?", "Ya koi doubt?");
    const { voice } = mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    await waitFor(() => expect(log).toHaveTextContent("Chalo, chlorophyll se shuru karein? Ya koi doubt?"));
    expect(c.calls.talkTurns[0]?.turns).toEqual([]);
    expect(c.calls.talkListens).toBe(1);
    expect(voice.said).toEqual(["Chalo, chlorophyll se shuru karein?", "Ya koi doubt?"]);
    await waitFor(() => expect(c.calls.talkSaved.at(-1)?.turns).toHaveLength(1));
    expect(within(dialog).getByText("Listening. Ask anything about this session.")).toBeInTheDocument();
  });

  test("each Rewise message has a speaker button that plays it again whole; tapped again it stops", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.tutorEvents = reply("Chalo, chlorophyll se shuru karein?", "Ya koi doubt?");
    const voice = heldVoice();
    mountSheet(c, voice);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    await waitFor(() => expect(voice.said).toHaveLength(1));
    act(() => voice.finishAll());
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    const play = await within(log).findByRole("button", { name: "Play this message again" });
    expect(play).toHaveAttribute("aria-pressed", "false");

    await user.click(play);
    expect(voice.said.slice(-1)).toEqual(["Chalo, chlorophyll se shuru karein?"]);
    const stop = within(log).getByRole("button", { name: "Stop playing" });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(stop.closest("li")).toHaveAttribute("data-replaying", "true");
    expect(within(dialog).getByText("Playing it again. Talk any time to cut in.")).toBeInTheDocument();
    // One message on screen, not a second copy being read.
    expect(within(log).getAllByRole("listitem")).toHaveLength(1);

    await user.click(stop);
    expect(within(log).getByRole("button", { name: "Play this message again" })).toBeInTheDocument();
    expect(within(dialog).getByText("Listening. Ask anything about this session.")).toBeInTheDocument();

    // Played through to the end, every sentence is said.
    await user.click(within(log).getByRole("button", { name: "Play this message again" }));
    act(() => voice.finishAll());
    expect(voice.said.slice(-2)).toEqual(["Chalo, chlorophyll se shuru karein?", "Ya koi doubt?"]);
    expect(within(log).getAllByRole("listitem")).toHaveLength(1);
  });

  test("no speaker buttons when the phone has no voice to play them with", async () => {
    const c = createFakeController();
    c.tutorEvents = reply("Shuru karein?");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    await waitFor(() => expect(within(dialog).getByRole("list", { name: "Your conversation" })).toHaveTextContent("Shuru karein?"));
    expect(within(dialog).queryByRole("button", { name: "Play this message again" })).toBeNull();
  });

  test("a typed question is sent with the conversation so far, and the answer follows it", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.tutorEvents = reply("Shuru karein?");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    await waitFor(() => expect(c.calls.talkSaved.length).toBeGreaterThan(0));
    c.tutorEvents = reply("Chlorophyll reflects green light.");
    await user.type(within(dialog).getByLabelText("Type instead"), "Why is a leaf green?");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(c.calls.talkTurns[1]?.turns.map((t) => `${t.role}: ${t.text}`)).toEqual(["tutor: Shuru karein?", "student: Why is a leaf green?"]);
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    await waitFor(() => expect(log).toHaveTextContent("Chlorophyll reflects green light."));
    expect(within(dialog).getByLabelText("Type instead")).toHaveValue("");
  });

  test("Interrupt works only while Rewise is answering; the microphone can be muted", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    let open!: () => void;
    c.tutorGate = new Promise((r) => (open = r));
    c.tutorEvents = reply("One.", "Two.");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    const interrupt = within(dialog).getByRole("button", { name: "Interrupt" });
    await waitFor(() => expect(within(dialog).getByText("Rewise is getting ready. You can start talking straight away.")).toBeInTheDocument());
    expect(interrupt).not.toHaveAttribute("aria-disabled");
    await user.click(interrupt);
    expect(within(dialog).getByText("Listening. Ask anything about this session.")).toBeInTheDocument();
    expect(interrupt).toHaveAttribute("aria-disabled", "true");
    await act(async () => open());

    const mute = within(dialog).getByRole("button", { name: "Mute microphone" });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    await user.click(mute);
    expect(mute).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByText("Microphone off. Type below, or turn it back on.")).toBeInTheDocument();
  });

  test("asking to hear it again is the student's, though the sheet has a Try again button", async () => {
    const c = createFakeController();
    c.tutorEvents = reply("Shuru karein?");
    mountSheet(c);
    await screen.findByRole("dialog", { name: "Talk it through" });
    await waitFor(() => expect(c.calls.talkSaved.length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText("Listening. Ask anything about this session.")).toBeInTheDocument());
    act(() => {
      c.talkEvents!.onInterim("try again");
      c.talkEvents!.onInterim("");
      c.talkEvents!.onSegment({ id: "a", seq: 0, text: "Try again?", startMs: 0, endMs: 0 });
    });
    await waitFor(() => expect(c.calls.talkTurns).toHaveLength(2), { timeout: 3000 });
    expect(c.calls.talkTurns[1]?.turns.at(-1)?.text).toBe("Try again?");
  });

  test("a blocked microphone says so, and typing still works", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.micError = new Error("Rewise can't use the microphone: it's blocked for this site. You can still type your questions.");
    c.tutorEvents = reply("Hello.");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("blocked for this site");
    expect(within(dialog).queryByRole("button", { name: "Mute microphone" })).toBeNull();
    await user.type(within(dialog).getByLabelText("Type instead"), "why green");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(c.calls.talkTurns.at(-1)?.turns.at(-1)?.text).toBe("why green");
  });

  test("offline: says Rewise can't hear while it listens; paused, says it can carry on once back online", async () => {
    const c = createFakeController();
    c.tutorEvents = reply("Hello.");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    await waitFor(() => expect(within(dialog).getByText("Hello.")).toBeInTheDocument());
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      act(() => void window.dispatchEvent(new Event("offline")));
      expect(within(dialog).getByText("Rewise can't hear or answer you until you're back online.")).toBeInTheDocument();
      act(() => c.talkEvents!.onInterrupted("track-muted"));
      expect(within(dialog).queryByText(/can't hear or answer you/)).toBeNull();
      expect(within(dialog).getByText("Rewise can carry on when you're back online.")).toBeInTheDocument();
    } finally {
      onLine.mockRestore();
    }
  });

  test("a failed answer says so in an alert, and Try again asks again", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.tutorEvents = [new Error("You're offline. Rewise can talk it through again when you're back online.")];
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("You're offline");
    c.tutorEvents = reply("Back again.");
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(dialog).getByRole("list", { name: "Your conversation" })).toHaveTextContent("Back again."));
  });

  test("a saved conversation shows as it was, and carries on without a new opening", async () => {
    const c = createFakeController();
    c.conversation = {
      sessionId: own.sessionId,
      owner: "device",
      startedAt: 1,
      updatedAt: 2,
      turns: [
        { id: "a", role: "tutor", text: "Shuru karein?", at: 1 },
        { id: "b", role: "student", text: "Green kyun?", at: 2 },
        { id: "c", role: "tutor", text: "Chlorophyll ki wajah se.", at: 3, interrupted: true },
      ],
    };
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    await waitFor(() => expect(within(log).getAllByRole("listitem")).toHaveLength(3));
    expect(log).toHaveTextContent("Chlorophyll ki wajah se. (you cut in)");
    expect(c.calls.talkTurns).toHaveLength(0);
  });

  test("a reply cut off shows whole: what was said, where they cut in, and the rest, still there to read", async () => {
    const c = createFakeController();
    c.conversation = {
      sessionId: own.sessionId,
      owner: "device",
      startedAt: 1,
      updatedAt: 2,
      turns: [
        { id: "a", role: "tutor", text: "Chlorophyll reflects green. It absorbs red and blue.", at: 1, interrupted: true, said: 27 },
        { id: "b", role: "student", text: "Wait, and stomata?", at: 2 },
      ],
    };
    c.tutorEvents = reply("Stomata are pores.");
    mountSheet(c);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    await waitFor(() => expect(log).toHaveTextContent("Chlorophyll reflects green. (you cut in here) It absorbs red and blue."));
    expect(within(log).getByText("It absorbs red and blue.", { exact: false })).toHaveClass("talk__unsaid");
    // Rewise is told how far it got, and what was only on screen.
    await waitFor(() => expect(c.calls.talkTurns).toHaveLength(1));
    expect(c.calls.talkTurns[0]?.turns[0]).toMatchObject({ interrupted: true, said: 27 });
  });

  test("a typed question while Rewise speaks cuts it off, and the rest of its reply stays on screen", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    // A voice still saying the first sentence when the student types.
    const voice = quickVoice();
    let events: TutorVoiceEvents | null = null;
    let queued = 0;
    voice.bind = (e) => {
      events = e;
      return () => (events = null);
    };
    voice.say = () => {
      if (queued++ === 0) events?.onStart(0);
    };
    voice.stop = () => (queued = 0);
    voice.busy = () => queued > 0;
    c.tutorEvents = reply("Chalo, chlorophyll se shuru karein?", "Ya pehle koi doubt?");
    mountSheet(c, voice);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    const log = within(dialog).getByRole("list", { name: "Your conversation" });
    await waitFor(() => expect(log).toHaveTextContent("Ya pehle koi doubt?"));
    c.tutorEvents = reply("Theek hai.");
    await user.type(within(dialog).getByLabelText("Type instead"), "doubt hai");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(log).toHaveTextContent("Chalo, chlorophyll se shuru karein? (you cut in here) Ya pehle koi doubt?"));
    expect(log).toHaveTextContent("doubt hai");
  });

  test("ending it saves, then learns from what was said", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.tutorEvents = reply("Hello.");
    let closed = 0;
    const view = mountSheet(c, quickVoice(), () => closed++);
    const dialog = await screen.findByRole("dialog", { name: "Talk it through" });
    await user.click(within(dialog).getByRole("button", { name: "End conversation" }));
    expect(closed).toBe(1);
    view.unmount();
    await waitFor(() => expect(c.calls.talkLearned).toEqual([own.sessionId]));
  });
});

describe("where Talk it through opens from", () => {
  function mount(c: FakeController, report: Report) {
    c.setState({ status: "report", report, sessionId: report.sessionId });
    return render(
      <SessionControllerContext.Provider value={c}>
        <ReportScreen />
      </SessionControllerContext.Provider>,
    );
  }

  test("on the student's own report: first in Study tools, and beside Done", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    mount(c, own);
    const tools = screen.getByRole("list", { name: "Study tools" });
    const tool = within(tools).getByRole("button", { name: "Talk it through" });
    expect(within(tools).getAllByRole("button")[0]).toBe(tool);
    expect(tool).toBeEnabled();
    expect(tool).toHaveAccessibleDescription("Ask your doubts out loud; Rewise talks back");
    const dock = screen.getAllByRole("button", { name: "Talk it through" }).find((b) => !tools.contains(b));
    expect(dock).toBeDefined();
    await user.click(dock!);
    expect(await screen.findByRole("dialog", { name: "Talk it through" })).toBeInTheDocument();
    await waitFor(() => expect(c.calls.talkTurns).toHaveLength(1));
  });

  test("never on the bundled sample", () => {
    const c = createFakeController();
    mount(c, sample);
    expect(screen.getByRole("button", { name: "Talk it through" })).toBeDisabled();
  });
});
