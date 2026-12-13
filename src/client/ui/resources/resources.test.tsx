// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";
import { ReportSchema, type Report } from "@shared/report";
import raw from "../../../../fixtures/reports/g01-photosynthesis.report.json?raw";
import type {
  AudioLike,
  AudioPlayerOptions,
  RecapPlayerOptions,
  UtteranceLike,
  VoiceLike,
} from "../../audio/recap-player";
import type { NeuralVoices, VoiceDownload } from "../../audio/piper/client";
import type { LanguageProfile } from "@shared/language";
import { SessionControllerContext } from "../../session/context";
import ReportScreen from "../ReportScreen";
import ResourceSheet from "../ResourceSheet";
import {
  createFakeController,
  type FakeController,
} from "../testing/fake-controller";

const fixture: Report = ReportSchema.parse(JSON.parse(raw));

function mount(c: FakeController, report: Report = fixture) {
  c.setState({ status: "report", report, sessionId: report.sessionId });
  return render(
    <SessionControllerContext.Provider value={c}>
      <ReportScreen />
    </SessionControllerContext.Provider>,
  );
}

afterEach(() => {
  document.body.removeAttribute("inert");
  localStorage.clear();
});

/** Opens Practice questions and makes questions of the picked types (the default when none are given). */
async function openPractice(user: ReturnType<typeof userEvent.setup>, types?: string[]): Promise<HTMLElement> {
  await user.click(tool("Practice questions"));
  const dialog = await screen.findByRole("dialog", { name: /Practice questions/ });
  if (types) {
    for (const box of within(dialog).getAllByRole("checkbox")) {
      const name = box.closest("label")?.textContent ?? "";
      if ((box as HTMLInputElement).checked !== types.includes(name)) await user.click(box);
    }
  }
  await user.click(within(dialog).getByRole("button", { name: "Make questions" }));
  return dialog;
}

/** A Study tools button, by its name. */
const tool = (name: string) => screen.getByRole("button", { name });

/** Opens Gap fixes and picks the gap that reads `statement`. */
async function openGapFix(user: ReturnType<typeof userEvent.setup>, statement: string): Promise<HTMLElement> {
  await user.click(tool("Gap fixes"));
  const chooser = await screen.findByRole("dialog", { name: /Gap fixes/ });
  await user.click(within(chooser).getByRole("button", { name: new RegExp(`^${statement.slice(0, 30)}`) }));
  return screen.findByRole("dialog", { name: /Fix this gap/ });
}

describe("study tools on a report", () => {
  test("the report only marks; recap, answers, practice, gap fixes and share live in Study tools", () => {
    mount(createFakeController());
    const main = document.querySelector<HTMLElement>(".ws-panel--main")!;
    for (const name of [/recap/i, /exam-ready/i, /practice/i, /fix this gap/i, /share/i]) {
      expect(within(main).queryByRole("button", { name })).toBeNull();
    }
    const tools = screen.getByRole("list", { name: "Study tools" });
    expect(within(tools).getAllByRole("button")).toHaveLength(7);
    for (const name of ["2-minute recap", "Exam-ready answer", "Practice questions", "Gap fixes", "Share report"]) {
      expect(within(tools).getByRole("button", { name })).toBeEnabled();
    }
    expect(tool("Practice questions")).toHaveAccessibleDescription("Questions on your gaps only");
    // Talk it through is the student's own: the bundled sample never reaches the network.
    expect(within(tools).getByRole("button", { name: "Talk it through" })).toBeDisabled();
    expect(within(main).queryByRole("button", { name: "Talk it through" })).toBeNull();
  });

  test("Gap fixes lists every non-solid key point and nothing solid", async () => {
    const user = userEvent.setup();
    mount(createFakeController());
    const keyPoints = fixture.topics.flatMap((t) => t.keyPoints);
    const nonSolid = keyPoints.filter((k) => k.verdict !== "solid");
    expect(nonSolid.length).toBeGreaterThan(1);
    await user.click(tool("Gap fixes"));
    const chooser = await screen.findByRole("dialog", { name: /Gap fixes/ });
    const choices = within(chooser).getAllByRole("button").filter((b) => b.classList.contains("choice"));
    expect(choices.map((b) => b.querySelector(".choice__label")?.textContent)).toEqual(nonSolid.map((k) => k.statement));
  });

  test("Practice questions and Gap fixes are off when every key point is solid; recap is off without topics", () => {
    const allSolid: Report = {
      ...fixture,
      topics: fixture.topics.map((t) => ({
        ...t,
        keyPoints: t.keyPoints.map((k) => ({
          ...k,
          verdict: "solid" as const,
          evidence: k.evidence ?? "said it",
          correction: null,
        })),
      })),
    };
    const { unmount } = mount(createFakeController(), allSolid);
    expect(tool("Practice questions")).toBeDisabled();
    expect(tool("Gap fixes")).toBeDisabled();
    expect(tool("2-minute recap")).toBeEnabled();
    expect(tool("Exam-ready answer")).toBeEnabled();
    unmount();

    mount(createFakeController(), { ...fixture, topics: [] });
    expect(tool("2-minute recap")).toBeDisabled();
    expect(tool("Exam-ready answer")).toBeDisabled();
  });

  test("gap fix streams the request for that key point", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    mount(c);
    const kp = fixture.topics[0]!.keyPoints.find(
      (k) => k.verdict === "missed",
    )!;
    const dialog = await openGapFix(user, kp.statement);
    await within(dialog).findByText(/Photosynthesis is how plants make food/);
    expect(c.calls.resourceRequests[0]).toMatchObject({
      kind: "gap-fix",
      keyPointId: kp.id,
    });
  });

  test("closing a gap fix returns focus to Gap fixes, even when the tap did not focus it", async () => {
    const user = userEvent.setup();
    mount(createFakeController());
    const kp = fixture.topics[0]!.keyPoints.find((k) => k.verdict === "missed")!;
    // fireEvent.click, unlike user.click, leaves focus where it was: what Safari does on a tap.
    fireEvent.click(tool("Gap fixes"));
    const chooser = await screen.findByRole("dialog", { name: /Gap fixes/ });
    fireEvent.click(within(chooser).getByRole("button", { name: new RegExp(`^${kp.statement.slice(0, 30)}`) }));
    await screen.findByRole("dialog", { name: /Fix this gap/ });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tool("Gap fixes")).toHaveFocus();
  });
});

describe("study tools kept with the session", () => {
  /** The student's own session (the sample's tools are never saved). */
  const own: Report = { ...fixture, sessionId: "own-1" };
  const topic = own.topics[0]!;
  const KEY = `exam-answer:${topic.id}`;

  async function openAnswer(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    await user.click(tool("Exam-ready answer"));
    const chooser = await screen.findByRole("dialog", { name: /Exam-ready answer/ });
    if (within(chooser).queryByText("Choose one")) {
      await user.click(within(chooser).getByRole("button", { name: new RegExp(`^${topic.title}`) }));
    }
    return screen.findByRole("dialog", { name: /Exam-ready answer/ });
  }

  const saveAnswer = (c: FakeController, text: string) =>
    c.savedTools.set(own.sessionId, { sessionId: own.sessionId, tools: [{ key: KEY, kind: "exam-answer", text, madeAt: 1_000 }], updatedAt: 1_000 });

  test("closing a tool while it is made does not stop it; it is there, made once, when opened again", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    let release!: () => void;
    c.resourceGate = new Promise((r) => (release = r));
    mount(c, own);
    const dialog = await openAnswer(user);
    expect(within(dialog).getByText(/keeps writing/)).toBeInTheDocument();
    await user.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tool("Exam-ready answer")).toHaveAccessibleDescription(/Making…/);

    await act(async () => release());
    await waitFor(() => expect(tool("Exam-ready answer")).toHaveAccessibleDescription(/ready/i));
    await c.tools.settled();
    expect(c.savedTools.get(own.sessionId)?.tools[0]).toMatchObject({ key: KEY, text: "Photosynthesis is how plants make food." });

    const again = await openAnswer(user);
    expect(within(again).getByText("Photosynthesis is how plants make food.")).toBeInTheDocument();
    expect(within(again).getByText(/Saved with this session/)).toBeInTheDocument();
    expect(c.calls.resourceRequests).toHaveLength(1);
  });

  test("a tool saved with the session is shown, not made again; Regenerate puts a new one in its place", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    saveAnswer(c, "The answer made last week.");
    mount(c, own);
    await waitFor(() => expect(tool("Exam-ready answer")).toHaveAccessibleDescription(/ready/i));
    const dialog = await openAnswer(user);
    expect(await within(dialog).findByText("The answer made last week.")).toBeInTheDocument();
    expect(c.calls.resourceRequests).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Regenerate" }));
    await within(dialog).findByText("Photosynthesis is how plants make food.");
    expect(within(dialog).queryByText("The answer made last week.")).toBeNull();
    expect(c.calls.resourceRequests).toHaveLength(1);
    await c.tools.settled();
    expect(c.savedTools.get(own.sessionId)?.tools.map((t) => t.text)).toEqual(["Photosynthesis is how plants make food."]);
  });

  test("a regeneration that fails keeps the copy from before", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    saveAnswer(c, "The answer made last week.");
    c.resourceError = new Error("HTTP 503");
    mount(c, own);
    const dialog = await openAnswer(user);
    await user.click(await within(dialog).findByRole("button", { name: "Regenerate" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Rewise couldn't make a new answer. This is the one you had.");
    expect(within(dialog).getByText("The answer made last week.")).toBeInTheDocument();
    await c.tools.settled();
    expect(c.savedTools.get(own.sessionId)?.tools[0]?.text).toBe("The answer made last week.");
  });

  test("saved practice questions open as they were; New questions asks for kinds, and the old set can be kept", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    const gapTopic = own.topics.find((t) => t.keyPoints.some((k) => k.verdict !== "solid"))!;
    c.savedTools.set(own.sessionId, {
      sessionId: own.sessionId,
      tools: [{ key: `practice:${gapTopic.id}`, kind: "practice", text: "First, why green?\nAnswer: chlorophyll.", types: ["short"], madeAt: 1_000 }],
      updatedAt: 1_000,
    });
    mount(c, own);
    await user.click(tool("Practice questions"));
    const chooser = await screen.findByRole("dialog", { name: /Practice questions/ });
    if (within(chooser).queryByText("Choose one")) {
      await user.click(within(chooser).getByRole("button", { name: new RegExp(`^${gapTopic.title}`) }));
    }
    const dialog = await screen.findByRole("dialog", { name: /Practice questions/ });
    expect((await within(dialog).findAllByText(/First, why green/)).length).toBeGreaterThan(0);
    expect(within(dialog).queryByRole("group", { name: "What kind of questions?" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "New questions" }));
    expect(within(dialog).getByRole("group", { name: "What kind of questions?" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Keep these questions" }));
    expect(within(dialog).getAllByText(/First, why green/).length).toBeGreaterThan(0);
    expect(c.calls.resourceRequests).toHaveLength(0);
  });
});

test("resource requests carry the language mix measured from the session's own words", async () => {
  const user = userEvent.setup();
  const c = createFakeController();
  mount(c);
  act(() =>
    c.setState({
      segments: [
        {
          id: "s0",
          seq: 0,
          text: "Photosynthesis is how green plants make glucose from sunlight, water and carbon dioxide.",
          startMs: 0,
          endMs: 4000,
        },
      ],
    }),
  );
  const kp = fixture.topics[0]!.keyPoints.find((k) => k.verdict === "missed")!;
  await openGapFix(user, kp.statement);
  expect(c.calls.resourceRequests[0]?.language).toEqual({ words: 12, mix: [{ lang: "en", share: 1 }] });
});

describe("practice sheet", () => {
  const SET = [
    "1. [MCQ] Which pigment absorbs light?\nA) Haemoglobin\nB) Chlorophyll\nC) Melanin\nD) Keratin\nAnswer: B\nWhy: It is in the chloroplasts.\n\n",
    "2. [SHORT] Where do gases leave the leaf?\nAnswer: Through the stomata.\nKey words: stomata / stoma\n\n",
    "3. [FILL] Plants take in ____ for photosynthesis.\nAnswer: carbon dioxide / CO2\n",
  ];

  test("asks which kinds of question first, and asks for those", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    mount(c);
    await user.click(tool("Practice questions"));
    const dialog = await screen.findByRole("dialog", { name: /Practice questions/ });
    const group = within(dialog).getByRole("group", { name: "What kind of questions?" });
    expect(within(group).getAllByRole("checkbox")).toHaveLength(5);
    expect(within(group).getByRole("checkbox", { name: "Multiple choice" })).toBeChecked();
    expect(within(group).getByRole("checkbox", { name: "Short answer" })).toBeChecked();
    expect(c.calls.resourceRequests).toHaveLength(0);
    // None picked: a hint, and nothing is written.
    await user.click(within(group).getByRole("checkbox", { name: "Multiple choice" }));
    await user.click(within(group).getByRole("checkbox", { name: "Short answer" }));
    await user.click(within(dialog).getByRole("button", { name: "Make questions" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Pick at least one kind of question.");
    expect(c.calls.resourceRequests).toHaveLength(0);
    await user.click(within(group).getByRole("checkbox", { name: "True or false" }));
    await user.click(within(group).getByRole("checkbox", { name: "Fill in the blank" }));
    await user.click(within(dialog).getByRole("button", { name: "Make questions" }));
    await waitFor(() => expect(c.calls.resourceRequests).toHaveLength(1));
    expect(c.calls.resourceRequests[0]).toMatchObject({ kind: "practice", types: ["true-false", "fill-blank"] });
    // Only the asked-for kinds are shown (the fill-in-the-blank question here).
    await within(dialog).findByRole("textbox", { name: /Plants take in/ });
    expect(within(dialog).queryByRole("radio")).toBeNull();
  });

  test("a multiple choice answer is checked on the phone, right or wrong", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    mount(c);
    const dialog = await openPractice(user);
    const mcq = await within(dialog).findByRole("group", { name: /Question 1, multiple choice: Which pigment/ });
    await user.click(within(dialog).getByRole("button", { name: "Check answer to question 1" }));
    expect(within(dialog).getByText("Pick an answer first.")).toBeInTheDocument();
    await user.click(within(mcq).getByRole("radio", { name: /Melanin/ }));
    await user.click(within(dialog).getByRole("button", { name: "Check answer to question 1" }));
    const result = await within(dialog).findByText(/Not quite\. The answer is B\) Chlorophyll\./);
    expect(result.closest(".practice__result")).toHaveFocus();
    expect(within(dialog).getByText("It is in the chloroplasts.")).toBeVisible();
    expect(within(mcq).getByRole("radio", { name: /Chlorophyll/ })).toBeDisabled();
    expect(c.calls.checkRequests).toHaveLength(0);
    expect(within(dialog).getByText(/0 of 1 checked answer right, 1 to go\./)).toBeInTheDocument();
  });

  test("a written answer with every key word is right on the phone, without asking Rewise", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    mount(c);
    const dialog = await openPractice(user);
    const box = await within(dialog).findByRole("textbox", { name: /Question 2, short answer: Where do gases leave/ });
    await user.type(box, "out through the Stomata");
    await user.click(within(dialog).getByRole("button", { name: "Check answer to question 2" }));
    await within(dialog).findByText("Right.");
    expect(c.calls.checkRequests).toHaveLength(0);
    expect(within(dialog).getByText(/Through the stomata\./)).toBeVisible();
  });

  test("a written answer the phone cannot confirm is checked by Rewise, with its feedback and the model answer", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    c.checkResult = { verdict: "partly", feedback: "Pores is right; name them: stomata." };
    mount(c);
    const dialog = await openPractice(user);
    const box = await within(dialog).findByRole("textbox", { name: /Question 2, short answer: Where do gases leave/ });
    await user.type(box, "tiny pores");
    await user.click(within(dialog).getByRole("button", { name: "Check answer to question 2" }));
    await within(dialog).findByText("Partly right.");
    expect(c.calls.checkRequests[0]).toMatchObject({
      type: "short",
      topic: "Photosynthesis",
      question: "Where do gases leave the leaf?",
      modelAnswer: "Through the stomata.",
      answer: "tiny pores",
    });
    expect(within(dialog).getByText("Pores is right; name them: stomata.")).toBeVisible();
    expect(within(dialog).getByText(/Through the stomata\./)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Try question 2 again" }));
    expect(box).toHaveFocus();
  });

  test("a fill-in-the-blank that matches is right without asking Rewise; a failed check offers to check again", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    c.checkResult = new Error("You seem to be offline.");
    mount(c);
    const dialog = await openPractice(user, ["Multiple choice", "Short answer", "Fill in the blank"]);
    const blank = await within(dialog).findByRole("textbox", { name: /Plants take in/ });
    await user.type(blank, "CO2{Enter}");
    await within(dialog).findByText("Right.");
    expect(c.calls.checkRequests).toHaveLength(0);
    await user.type(within(dialog).getByRole("textbox", { name: /Where do gases leave/ }), "the roots");
    await user.click(within(dialog).getByRole("button", { name: "Check answer to question 2" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("You seem to be offline.");
    expect(within(dialog).getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  test("New questions goes back to the choice of kinds", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = SET;
    mount(c);
    const dialog = await openPractice(user);
    await user.click(await within(dialog).findByRole("button", { name: "New questions" }));
    expect(within(dialog).getByRole("group", { name: "What kind of questions?" })).toBeInTheDocument();
  });

  test("falls back to plain text when the text cannot be parsed", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Think about stomata and chlorophyll."];
    mount(c);
    const dialog = await openPractice(user);
    await within(dialog).findByText("Think about stomata and chlorophyll.");
    expect(within(dialog).queryByRole("button", { name: /^Check answer/ })).toBeNull();
  });
});

describe("sheet failure states", () => {
  test("a stream with no text shows an alert with Try again, never raw error text", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = [];
    mount(c);
    await openPractice(user);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Rewise couldn't make these questions.");
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  test("a thrown error shows the friendly copy, not its message", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceError = new Error("HTTP 503 upstream exploded");
    mount(c);
    await openPractice(user);
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("503");
  });

  test("unparsed practice text keeps answers hidden until shown", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = [
      "First, why green?\nAnswer: chlorophyll.\nSecond, which gas?\nAnswer: carbon dioxide.",
    ];
    mount(c);
    const dialog = await openPractice(user);
    const toggle = await within(dialog).findByRole("button", {
      name: "Show answers",
    });
    expect(within(dialog).getAllByText(/First, why green/)[0]).toBeVisible();
    expect(dialog.textContent).toContain("chlorophyll");
    expect(
      within(dialog)
        .getAllByText(/Answer: chlorophyll/)
        .at(-1),
    ).not.toBeVisible();
    await user.click(toggle);
    expect(
      within(dialog)
        .getAllByText(/Answer: chlorophyll/)
        .at(-1),
    ).toBeVisible();
  });
});

describe("recap sheet", () => {
  function fakeSpeech(voices: VoiceLike[] = []) {
    const spoken: UtteranceLike[] = [];
    const calls: string[] = [];
    const opts: RecapPlayerOptions = {
      synth: {
        speak: (u) => void spoken.push(u),
        cancel: () => void calls.push("cancel"),
        pause: () => void calls.push("pause"),
        resume: () => void calls.push("resume"),
        getVoices: () => voices,
      },
      createUtterance: (text) => ({
        text,
        lang: "",
        voice: null,
        rate: 1,
        onstart: null,
        onend: null,
        onerror: null,
      }),
    };
    return { opts, spoken, calls };
  }

  const ENGLISH: LanguageProfile = { words: 30, mix: [{ lang: "en", share: 1 }] };

  function mountSheet(
    c: FakeController,
    speech: RecapPlayerOptions | null,
    onClose = () => {},
    audio: AudioPlayerOptions | null = null,
    neural: NeuralVoices | null = null,
    language: LanguageProfile = ENGLISH,
  ) {
    return render(
      <SessionControllerContext.Provider value={c}>
        <ResourceSheet
          spec={{ kind: "recap", report: fixture }}
          sessionId={fixture.sessionId}
          level="class-10"
          transcript=""
          language={language}
          material={null}
          onClose={onClose}
          speech={speech}
          audio={audio}
          neural={neural}
        />
      </SessionControllerContext.Provider>,
    );
  }

  /** The Play button once the voice is ready (it waits, aria-disabled, while the voice is prepared). */
  async function readyPlay() {
    const play = await screen.findByRole("button", { name: "Play" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Play" })).not.toHaveAttribute("aria-disabled"));
    return play;
  }

  /** Fake Piper voices: a clip is a Blob of the sentence's text. */
  function fakeNeural(opts: { gate?: Promise<void>; progress?: VoiceDownload[]; fail?: boolean; failOn?: string } = {}) {
    const spoken: string[] = [];
    const warmed: string[] = [];
    const voices: NeuralVoices = {
      has: (lang) => lang === "hi",
      async load(lang, onDownload) {
        for (const p of opts.progress ?? []) onDownload?.(p);
        if (opts.gate) await opts.gate;
        if (opts.fail) throw new Error("offline");
        const clips = new Map<string, Promise<Blob>>(); // the same text again returns the same clip
        return {
          lang,
          speak(t) {
            if (!clips.has(t)) {
              clips.set(
                t,
                t === opts.failOn ? Promise.reject(new Error("voice crashed")) : (spoken.push(t), Promise.resolve(new Blob([t], { type: "audio/wav" }))),
              );
            }
            return clips.get(t)!;
          },
        };
      },
      warm: (lang) => void warmed.push(lang),
    };
    return { voices, spoken, warmed };
  }

  /** A fake audio element: src is the clip's text (createUrl reads it back). */
  function fakeAudio() {
    const log: string[] = [];
    const listeners = new Map<string, Set<() => void>>();
    let ended = false; // like a real element: true once a clip has played to the end, false again on play()
    const el: AudioLike = {
      src: "",
      preload: "",
      get ended() {
        return ended;
      },
      play: (): Promise<void> => ((ended = false), log.push(`play ${el.src}`), Promise.resolve()),
      pause: () => void log.push("pause"),
      load: () => undefined,
      removeAttribute: () => void (el.src = ""),
      addEventListener: (t: string, l: () => void) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(l),
      removeEventListener: (t: string, l: () => void) => void listeners.get(t)?.delete(l),
    };
    const urls = new Map<Blob, string>();
    const options: AudioPlayerOptions = {
      createAudio: () => el,
      createUrl: (blob) => {
        const url = `blob:${urls.size + 1}`;
        urls.set(blob, url);
        return url;
      },
      revokeUrl: (u) => void log.push(`revoke ${u}`),
    };
    const textOf = async (url: string) => {
      for (const [blob, u] of urls) if (u === url) return blob.text();
      return "";
    };
    const fire = (type: string) =>
      act(() => {
        if (type === "ended") ended = true;
        listeners.get(type)?.forEach((l) => l());
      });
    return { el, log, options, textOf, fire };
  }

  test("plays per sentence, highlights the current one, pauses and stops on Escape and unmount", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Pehli baat. Doosri baat. Teesri baat."];
    const f = fakeSpeech();
    const { unmount } = mountSheet(c, f.opts);
    await user.click(await readyPlay());
    expect(f.spoken.map((u) => u.text)).toEqual([
      "Pehli baat.",
      "Doosri baat.",
      "Teesri baat.",
    ]);
    act(() => f.spoken[1]!.onstart?.());
    expect(screen.getByText("Doosri baat.")).toHaveAttribute(
      "data-speaking",
      "true",
    );
    expect(screen.getByText("Pehli baat.")).not.toHaveAttribute(
      "data-speaking",
    );

    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(f.calls).toContain("pause");
    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(f.calls).toContain("resume");

    f.calls.length = 0;
    await user.keyboard("{Escape}");
    expect(f.calls).toContain("cancel");
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Play" }));
    f.calls.length = 0;
    unmount();
    expect(f.calls).toContain("cancel");
  });

  test("shows the text with a note when speechSynthesis is missing", async () => {
    const c = createFakeController();
    c.resourceChunks = ["Pehli baat. Doosri baat."];
    mountSheet(c, null);
    expect(
      await screen.findByText(
        "Your browser can't read this aloud; here's the recap to read.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Pehli baat. Doosri baat.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  });

  test("Play waits while the voice is prepared; the recap is announced only once it can play", async () => {
    const announcer = document.createElement("div");
    announcer.id = "rewise-announcer";
    document.body.append(announcer);
    try {
      const user = userEvent.setup();
      const c = createFakeController();
      c.resourceChunks = ["Pehli baat. Doosri baat."];
      let release!: () => void;
      c.voiceGate = new Promise<void>((r) => (release = r));
      const f = fakeSpeech();
      mountSheet(c, f.opts);
      expect(await screen.findByText("Getting the voice ready…")).toBeInTheDocument();
      const play = screen.getByRole("button", { name: "Play" });
      expect(play).toHaveAttribute("aria-disabled", "true");
      await user.click(play);
      expect(f.spoken).toHaveLength(0);
      await new Promise((r) => setTimeout(r, 80));
      expect(announcer.textContent).not.toBe("Recap is ready.");

      await act(async () => release());
      await waitFor(() => expect(announcer.textContent).toBe("Recap is ready."));
      expect(c.calls.voiceRequests[0]).toEqual({
        paragraphs: [["Pehli baat.", "Doosri baat."]],
        language: { words: 30, mix: [{ lang: "en", share: 1 }] },
      });
      await user.click(await readyPlay());
      expect(f.spoken).toHaveLength(2);
    } finally {
      announcer.remove();
    }
  });

  test("the phone's Hindi voice reads the speech script while the Roman text stays on screen", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai. Well done."];
    c.recapVoice = { lang: "hi", paragraphs: [["ये core idea है.", "Well done."]] };
    const f = fakeSpeech([{ lang: "en-IN" }, { lang: "hi-IN" }]);
    mountSheet(c, f.opts);
    await user.click(await readyPlay());
    expect(f.spoken.map((u) => [u.text, u.lang])).toEqual([
      ["ये core idea है.", "hi-IN"],
      ["Well done.", "hi-IN"],
    ]);
    expect(screen.getByText("Ye core idea hai.")).toBeInTheDocument();
  });

  test("with a neural voice, Play plays each sentence's clip in order, the highlight follows, the phone's voice stays silent", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Pehli baat. Doosri baat."];
    c.recapVoice = { lang: "hi", paragraphs: [["पहली बात.", "दूसरी बात."]] };
    const n = fakeNeural();
    const a = fakeAudio();
    const f = fakeSpeech([{ lang: "hi-IN" }]);
    const { unmount } = mountSheet(c, f.opts, () => {}, a.options, n.voices);
    await user.click(await readyPlay());
    expect(await a.textOf(a.el.src)).toBe("पहली बात.");
    expect(a.log).toContain(`play ${a.el.src}`);
    expect(screen.getByText("Pehli baat.")).toHaveAttribute("data-speaking", "true");
    await waitFor(() => expect(n.spoken).toEqual(["पहली बात.", "दूसरी बात."]));

    a.fire("ended");
    await waitFor(async () => expect(await a.textOf(a.el.src)).toBe("दूसरी बात."));
    expect(screen.getByText("Doosri baat.")).toHaveAttribute("data-speaking", "true");
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(a.log.at(-1)).toBe("pause");
    await user.click(screen.getByRole("button", { name: "Resume" }));
    a.fire("ended");
    expect(screen.getByRole("button", { name: "Play" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByText("Doosri baat.")).not.toHaveAttribute("data-speaking");
    expect(f.spoken).toHaveLength(0);
    unmount();
    expect(a.log.some((l) => l.startsWith("revoke blob:"))).toBe(true);
  });

  test("the sheet starts downloading the likely voice as soon as the recap is asked for", async () => {
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai."];
    c.resourceGate = new Promise(() => undefined); // the text is still being written
    const n = fakeNeural();
    mountSheet(c, fakeSpeech().opts, () => {}, fakeAudio().options, n.voices, {
      words: 40,
      mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }],
    });
    await waitFor(() => expect(n.warmed).toEqual(["hi"]));
  });

  test("with too little speech to tell the language, nothing downloads before the recap is written", async () => {
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai."];
    c.resourceGate = new Promise(() => undefined);
    const n = fakeNeural();
    mountSheet(c, fakeSpeech().opts, () => {}, fakeAudio().options, n.voices, { words: 0, mix: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(n.warmed).toEqual([]);
  });

  test("while the voice downloads, the progress shows and the phone's voice can read it instead", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai."];
    c.recapVoice = { lang: "hi", paragraphs: [["ये कोर आइडिया है."]] };
    let release!: () => void;
    const n = fakeNeural({ gate: new Promise((r) => (release = r)), progress: [{ loaded: 31_500_000, total: 63_000_000 }] });
    const a = fakeAudio();
    const f = fakeSpeech([{ lang: "hi-IN" }]);
    mountSheet(c, f.opts, () => {}, a.options, n.voices);
    expect(await screen.findByText("Downloading the Hindi voice: 50% of 63 MB. It downloads only once.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Use the phone's voice now" }));
    await user.click(await readyPlay());
    expect(f.spoken.map((u) => u.text)).toEqual(["ये कोर आइडिया है."]);
    await act(async () => release());
    expect(a.log).toEqual([]); // the voice that finished downloading later does not take over
  });

  test("the phone's voice is offered for the whole wait, not only while a download shows progress", async () => {
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai."];
    c.recapVoice = { lang: "hi", paragraphs: [["ये कोर आइडिया है."]] };
    mountSheet(c, fakeSpeech([{ lang: "hi-IN" }]).opts, () => {}, fakeAudio().options, fakeNeural({ gate: new Promise(() => undefined) }).voices);
    expect(await screen.findByRole("button", { name: "Use the phone's voice now" })).toBeInTheDocument();
    expect(screen.getByText("Getting the voice ready…")).toBeInTheDocument(); // a cached voice loading: no percentage
  });

  test("a neural voice that cannot load leaves the recap to the phone's voice", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Ye core idea hai."];
    c.recapVoice = { lang: "hi", paragraphs: [["ये कोर आइडिया है."]] };
    const a = fakeAudio();
    const f = fakeSpeech([{ lang: "hi-IN" }]);
    mountSheet(c, f.opts, () => {}, a.options, fakeNeural({ fail: true }).voices);
    await user.click(await readyPlay());
    expect(f.spoken.map((u) => [u.text, u.lang])).toEqual([["ये कोर आइडिया है.", "hi-IN"]]);
    expect(a.log).toEqual([]);
  });

  test("a voice that breaks mid-recap hands over to the phone's voice and says so", async () => {
    const announcer = document.createElement("div");
    announcer.id = "rewise-announcer";
    document.body.append(announcer);
    try {
      const user = userEvent.setup();
      const c = createFakeController();
      c.resourceChunks = ["Pehli baat. Doosri baat."];
      c.recapVoice = { lang: "hi", paragraphs: [["पहली बात.", "दूसरी बात."]] };
      const a = fakeAudio();
      const f = fakeSpeech([{ lang: "hi-IN" }]);
      mountSheet(c, f.opts, () => {}, a.options, fakeNeural({ failOn: "दूसरी बात." }).voices);
      await user.click(await readyPlay());
      a.fire("ended");
      await waitFor(() =>
        expect(announcer.textContent).toBe("The voice stopped working, so your phone's voice will read the recap."),
      );
      await user.click(await readyPlay());
      expect(f.spoken.map((u) => u.text)).toEqual(["पहली बात.", "दूसरी बात."]);
    } finally {
      announcer.remove();
    }
  });
});
