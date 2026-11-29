// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
import { SessionControllerContext } from "../../session/context";
import ReportScreen from "../ReportScreen";
import ResourceSheet from "../ResourceSheet";
import {
  createFakeController,
  type FakeController,
} from "../testing/fake-controller";

/** The Fix this gap button inside the key point that shows `statement`. */
function fixButton(statement: string): HTMLElement | null {
  const li = screen.queryByText(statement)?.closest("li");
  return li
    ? within(li as HTMLElement).queryByRole("button", { name: /^Fix this gap/ })
    : null;
}

const fixture: Report = ReportSchema.parse(JSON.parse(raw));

function mount(c: FakeController, report: Report = fixture) {
  c.setState({ status: "report", report, sessionId: report.sessionId });
  return render(
    <SessionControllerContext.Provider value={c}>
      <ReportScreen />
    </SessionControllerContext.Provider>,
  );
}

afterEach(() => document.body.removeAttribute("inert"));

describe("report resource buttons", () => {
  test("Fix this gap appears only on non-solid key points, named with the statement", () => {
    mount(createFakeController());
    const nonSolid = fixture.topics
      .flatMap((t) => t.keyPoints)
      .filter((k) => k.verdict !== "solid");
    const solid = fixture.topics
      .flatMap((t) => t.keyPoints)
      .filter((k) => k.verdict === "solid");
    expect(nonSolid.length).toBeGreaterThan(0);
    expect(solid.length).toBeGreaterThan(0);
    for (const k of nonSolid) {
      const b = fixButton(k.statement)!;
      expect(b).toHaveTextContent("Fix this gap");
      const s = k.statement;
      expect(b).toHaveAccessibleName(
        `Fix this gap: ${s.length > 60 ? `${s.slice(0, 60).trimEnd()}…` : s}`,
      );
    }
    for (const k of solid) {
      expect(fixButton(k.statement)).toBeNull();
    }
    expect(
      screen.getAllByRole("button", { name: /^Fix this gap/ }),
    ).toHaveLength(nonSolid.length);
  });

  test("Practice questions only on topics with a non-solid key point; recap only on complete reports", () => {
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
    expect(
      screen.queryByRole("button", { name: /^Practice questions/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Fix this gap/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Listen to a 2-minute recap" }),
    ).toBeInTheDocument();
    unmount();

    mount(createFakeController());
    expect(
      screen.getAllByRole("button", { name: /^Practice questions/ }).length,
    ).toBeGreaterThan(0);
  });

  test("no recap button when there are no topics or the report is not complete", () => {
    mount(createFakeController(), { ...fixture, topics: [] });
    expect(
      screen.queryByRole("button", { name: "Listen to a 2-minute recap" }),
    ).toBeNull();
  });

  test("gap fix streams the request for that key point", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    mount(c);
    const kp = fixture.topics[0]!.keyPoints.find(
      (k) => k.verdict === "missed",
    )!;
    await user.click(fixButton(kp.statement)!);
    const dialog = await screen.findByRole("dialog", { name: /Fix this gap/ });
    await within(dialog).findByText(/Photosynthesis is how plants make food/);
    expect(c.calls.resourceRequests[0]).toMatchObject({
      kind: "gap-fix",
      keyPointId: kp.id,
    });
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
  await user.click(fixButton(kp.statement)!);
  await screen.findByRole("dialog", { name: /Fix this gap/ });
  expect(c.calls.resourceRequests[0]?.language).toEqual({ words: 12, mix: [{ lang: "en", share: 1 }] });
});

describe("practice sheet", () => {
  test("renders an ordered list with Show answer disclosures", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = [
      "1. What is chlorophyll?\nAnswer: A green pigment.\n\n",
      "2. Where do gases leave?\nAnswer: Stomata.\n",
    ];
    mount(c);
    await user.click(
      screen.getAllByRole("button", { name: /^Practice questions/ })[0]!,
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Practice questions/,
    });
    const toggles = await within(dialog).findAllByRole("button", {
      name: /^Show answer to question \d+$/,
    });
    expect(toggles).toHaveLength(2);
    expect(within(dialog).getByRole("list").tagName).toBe("OL");
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");
    expect(within(dialog).getByText("A green pigment.")).not.toBeVisible();
    await user.click(toggles[0]!);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText("A green pigment.")).toBeVisible();
  });

  test("falls back to plain text when the text cannot be parsed", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Think about stomata and chlorophyll."];
    mount(c);
    await user.click(
      screen.getAllByRole("button", { name: /^Practice questions/ })[0]!,
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Practice questions/,
    });
    await within(dialog).findByText("Think about stomata and chlorophyll.");
    expect(
      within(dialog).queryByRole("button", { name: /^Show answer/ }),
    ).toBeNull();
  });
});

describe("sheet failure states", () => {
  test("a stream with no text shows an alert with Try again, never raw error text", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = [];
    mount(c);
    await user.click(
      screen.getAllByRole("button", { name: /^Practice questions/ })[0]!,
    );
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
    await user.click(
      screen.getAllByRole("button", { name: /^Practice questions/ })[0]!,
    );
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
    await user.click(
      screen.getAllByRole("button", { name: /^Practice questions/ })[0]!,
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Practice questions/,
    });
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

  function mountSheet(
    c: FakeController,
    speech: RecapPlayerOptions | null,
    onClose = () => {},
    audio: AudioPlayerOptions | null = null,
  ) {
    return render(
      <SessionControllerContext.Provider value={c}>
        <ResourceSheet
          spec={{ kind: "recap", report: fixture }}
          level="class-10"
          transcript=""
          language={{ words: 30, mix: [{ lang: "en", share: 1 }] }}
          material={null}
          onClose={onClose}
          speech={speech}
          audio={audio}
        />
      </SessionControllerContext.Provider>,
    );
  }

  /** The Play button once the voice is ready (it waits, aria-disabled, while the voice is prepared). */
  async function readyPlay() {
    await screen.findByRole("button", { name: "Play" });
    await waitFor(() => expect(screen.queryByText("Getting the voice ready…")).toBeNull());
    return screen.getByRole("button", { name: "Play" });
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
    c.recapVoice = { lang: "hi", paragraphs: [["ये core idea है.", "Well done."]], audio: null };
    const f = fakeSpeech([{ lang: "en-IN" }, { lang: "hi-IN" }]);
    mountSheet(c, f.opts);
    await user.click(await readyPlay());
    expect(f.spoken.map((u) => [u.text, u.lang])).toEqual([
      ["ये core idea है.", "hi-IN"],
      ["Well done.", "hi-IN"],
    ]);
    expect(screen.getByText("Ye core idea hai.")).toBeInTheDocument();
  });

  test("with the server voice's recording, Play plays it and the phone's voice stays silent", async () => {
    const user = userEvent.setup();
    const c = createFakeController();
    c.resourceChunks = ["Pehli baat. Doosri baat."];
    c.recapVoice = {
      lang: "hi",
      paragraphs: [["पहली बात.", "दूसरी बात."]],
      audio: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }),
    };
    const log: string[] = [];
    const el = {
      src: "",
      preload: "",
      currentTime: 0,
      duration: Number.NaN,
      ended: false,
      play: () => (log.push("play"), Promise.resolve()),
      pause: () => void log.push("pause"),
      load: () => undefined,
      removeAttribute: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } satisfies AudioLike;
    const audio: AudioPlayerOptions = {
      createAudio: () => el,
      createUrl: () => "blob:recap",
      revokeUrl: (u) => void log.push(`revoke ${u}`),
    };
    const f = fakeSpeech([{ lang: "hi-IN" }]);
    const { unmount } = mountSheet(c, f.opts, () => {}, audio);
    await user.click(await readyPlay());
    expect(log).toEqual(["play"]);
    expect(el.src).toBe("blob:recap");
    expect(f.spoken).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(log).toContain("pause");
    unmount();
    expect(log).toContain("revoke blob:recap");
  });
});
