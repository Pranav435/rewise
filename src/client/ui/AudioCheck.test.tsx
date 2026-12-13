// @vitest-environment jsdom
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { ECHO_BURST_MS, ECHO_BURSTS, ECHO_LEAD_MS, ECHO_SPACING_MS } from "../../core/audio-check";
import type { AudioCheckRun, AudioCheckRunner, AudioCheckStep } from "../capture/audio-check";
import { SessionControllerContext } from "../session/context";
import { AudioCheckSheet, READ_ALOUD } from "./AudioCheck";
import { createFakeController } from "./testing/fake-controller";

/** The sheet inside a session controller, which it tells when the microphone was allowed. */
function renderSheet(sheet: React.ReactElement) {
  const controller = createFakeController();
  const view = render(<SessionControllerContext.Provider value={controller}>{sheet}</SessionControllerContext.Provider>);
  return { controller, ...view };
}

const RATE = 16_000;
const amp = (db: number) => 10 ** (db / 20) * Math.sqrt(3);

/** Seeded noise (a small LCG is plenty here): the same room every run. */
function noise(ms: number, db: number, seed = 1): Float32Array {
  let x = seed;
  const out = new Float32Array((RATE * ms) / 1000);
  for (let i = 0; i < out.length; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out[i] = ((x / 2147483648) * 2 - 1) * amp(db);
  }
  return out;
}

function withVoice(room: Float32Array, db: number): Float32Array {
  const out = room.slice();
  const v = noise((out.length * 1000) / RATE, db, 7);
  for (let i = 0; i < out.length; i++) out[i]! += v[i]! * 1.6 * Math.max(0, Math.sin((2 * Math.PI * 4 * i) / RATE)) ** 0.7;
  return out;
}

function withBursts(room: Float32Array, rt60: number): Float32Array {
  const out = room.slice();
  const b = noise(ECHO_SPACING_MS, -18, 9);
  for (let n = 0; n < ECHO_BURSTS; n++) {
    const start = Math.round((RATE * (ECHO_LEAD_MS + n * ECHO_SPACING_MS)) / 1000);
    const burst = Math.round((RATE * ECHO_BURST_MS) / 1000);
    for (let i = 0; i < b.length && start + i < out.length; i++) {
      out[start + i]! += b[i]! * (i < burst ? 1 : Math.exp((-6.91 * (i - burst)) / RATE / rt60));
    }
  }
  return out;
}

/** What the browser turned on: a session's clean-up, as asked. */
const PROCESSED = { noiseSuppression: true, echoCancellation: true, autoGainControl: true, sampleRate: 48_000, label: "Built-in microphone" };
const ECHO_LENGTH_MS = ECHO_LEAD_MS + ECHO_BURSTS * ECHO_SPACING_MS + 400;

const QUIET_ROOM: AudioCheckRun = {
  rate: RATE,
  quiet: noise(3000, -70, 1),
  voice: withVoice(noise(5000, -70, 2), -26),
  echo: withBursts(noise(ECHO_LENGTH_MS, -70, 3), 0.3),
  processing: PROCESSED,
};

/** A loud fan, a voice that hardly rises over it, and a speaker the microphone never hears. */
const HARD_ROOM: AudioCheckRun = {
  rate: RATE,
  quiet: noise(3000, -34, 1),
  voice: withVoice(noise(5000, -34, 2), -30),
  echo: noise(ECHO_LENGTH_MS, -34, 3),
  processing: { ...PROCESSED, autoGainControl: false },
};

/** Steps through the check when told to, so the test can look at each step. */
function fakeRunner(recording: AudioCheckRun) {
  let step: (s: AudioCheckStep) => void = () => undefined;
  let finish: () => void = () => undefined;
  const runner: AudioCheckRunner & { step: (s: AudioCheckStep) => void; finish: () => void } = {
    run: vi.fn(({ onStep }) => {
      step = onStep;
      onStep("starting");
      return new Promise<AudioCheckRun>((resolve) => {
        finish = () => resolve(recording);
      });
    }),
    level: () => 0.5,
    doneSpeaking: vi.fn(),
    play: vi.fn(() => Promise.resolve()),
    stopPlaying: vi.fn(),
    dispose: vi.fn(),
    step: (s) => step(s),
    finish: () => finish(),
  };
  return runner;
}

describe("sound check", () => {
  test("Settings' check: explains the steps, runs them, and marks a quiet, furnished room good to go", async () => {
    const user = userEvent.setup();
    const runner = fakeRunner(QUIET_ROOM);
    const onClose = vi.fn();
    const { controller } = renderSheet(<AudioCheckSheet mode="full" onClose={onClose} createRunner={() => runner} />);
    const dialog = screen.getByRole("dialog", { name: "Sound check" });
    expect(within(dialog).getByText(/read a sentence aloud/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Start the check" }));
    expect(runner.run).toHaveBeenCalledWith(expect.objectContaining({ echo: true }));
    expect(screen.getByRole("heading", { name: "Opening the microphone…" })).toBeInTheDocument();

    expect(controller.calls.micAllowed).toBe(0);
    act(() => runner.step("quiet"));
    // The microphone is open: Start will not ask for it again.
    expect(controller.calls.micAllowed).toBe(1);
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Stay quiet" })).toBeInTheDocument();

    act(() => runner.step("speak"));
    expect(screen.getByText(READ_ALOUD)).toBeInTheDocument();
    // Not before the reading has had time to start.
    expect(screen.getByRole("button", { name: "I've finished reading" })).toBeDisabled();

    act(() => runner.step("echo"));
    expect(screen.getByText(/three short hisses/)).toBeInTheDocument();

    await act(async () => runner.finish());
    const heading = await screen.findByRole("heading", { name: "Good to go" });
    expect(heading).toHaveFocus();
    const results = screen.getByRole("list", { name: "Results" });
    for (const [label, verdict] of [
      ["Microphone", "Clear"],
      ["Background noise", "Quiet"],
      ["Echo", "Low"],
      ["Speaker", "Works"],
    ] as const) {
      const row = within(results).getByText(label).closest("li")!;
      expect(row).toHaveTextContent(verdict);
      expect(row).toHaveTextContent("Fine:");
    }
    // Nothing to fix, so no list of fixes; the numbers are there, folded away, with what the browser turned on.
    expect(screen.queryByRole("heading", { name: "To fix" })).toBeNull();
    const details = screen.getByText("Measurements").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("Noise suppression").nextElementSibling).toHaveTextContent("On");
    expect(within(details).getByText("Hisses heard").nextElementSibling).toHaveTextContent("3 of 3");
    expect(within(details).getByText("Microphone").nextElementSibling).toHaveTextContent("Built-in microphone, 48000 Hz");

    await user.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.getByText("Speaker and microphone both work.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Hear what Rewise heard" }));
    expect(runner.play).toHaveBeenCalledWith(QUIET_ROOM.voice);

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });

  test("a noisy room says what is wrong and what to do; the microphone check leaves the speaker out", async () => {
    const user = userEvent.setup();
    const runner = fakeRunner(HARD_ROOM);
    renderSheet(<AudioCheckSheet mode="mic" onClose={() => undefined} createRunner={() => runner} />);
    await user.click(within(screen.getByRole("dialog", { name: "Microphone check" })).getByRole("button", { name: "Start the check" }));
    await act(async () => runner.finish());

    expect(await screen.findByRole("heading", { name: "Rewise may struggle to hear you here" })).toHaveFocus();
    const results = screen.getByRole("list", { name: "Results" });
    const noiseRow = within(results).getByText("Background noise").closest("li")!;
    expect(noiseRow).toHaveTextContent("Too noisy: a hum");
    expect(within(results).getByText("Echo").closest("li")).toHaveTextContent("Not measured");
    // What to do, one line each, the problems first.
    const fixes = screen.getByRole("heading", { name: "To fix" }).nextElementSibling!;
    const lines = within(fixes as HTMLElement).getAllByRole("listitem").map((li) => li.textContent);
    expect(lines.slice(0, 2)).toEqual(["Check the microphone isn't muted, covered, or the wrong one.", "Turn off the fan or air conditioner, or move."]);
    // Echo couldn't be measured over the fan: last, after the problems.
    expect(lines.at(-1)).toBe("Turn the volume up to measure it.");
    expect(within(screen.getByText("Measurements").closest("details")!).getByText("Automatic gain").nextElementSibling).toHaveTextContent("Off");
    expect(within(results).queryByText("Speaker")).toBeNull();
    expect(screen.queryByRole("group", { name: "Did you hear three short hisses?" })).toBeNull();
  });

  test("opened from a paused session: the way back replaces Done, with a word on going on in a hard room", async () => {
    const user = userEvent.setup();
    const runner = fakeRunner(HARD_ROOM);
    const onClick = vi.fn();
    renderSheet(
      <AudioCheckSheet
        mode="mic"
        onClose={() => undefined}
        followUp={{ label: "Start again", note: "Nothing was heard yet, so the session starts again from the beginning.", onClick }}
        createRunner={() => runner}
      />,
    );
    await user.click(within(screen.getByRole("dialog", { name: "Microphone check" })).getByRole("button", { name: "Start the check" }));
    await act(async () => runner.finish());
    await screen.findByRole("heading", { name: "Rewise may struggle to hear you here" });
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.getByText(/^You can go on anyway, but Rewise may not hear you well\. Nothing was heard yet/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start again" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("the speaker question weighs the answer against what the microphone heard", async () => {
    const user = userEvent.setup();
    const runner = fakeRunner(HARD_ROOM);
    renderSheet(<AudioCheckSheet mode="full" onClose={() => undefined} createRunner={() => runner} />);
    await user.click(screen.getByRole("button", { name: "Start the check" }));
    await act(async () => runner.finish());
    const question = await screen.findByRole("group", { name: "Did you hear three short hisses?" });
    await user.click(within(question).getByRole("button", { name: "No" }));
    expect(within(question).getByRole("button", { name: "No" })).toHaveAttribute("aria-pressed", "true");
    expect(question).toHaveTextContent(/Turn the volume up/);
    await user.click(within(question).getByRole("button", { name: "Yes" }));
    expect(question).toHaveTextContent(/probably through headphones/);
  });

  test("a blocked microphone says how to fix it; Try again runs the check again", async () => {
    const user = userEvent.setup();
    const blocked: AudioCheckRunner = {
      run: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
      level: () => 0,
      doneSpeaking: () => undefined,
      play: () => Promise.resolve(),
      stopPlaying: () => undefined,
      dispose: vi.fn(),
    };
    const runner = fakeRunner(QUIET_ROOM);
    const make = vi.fn<() => AudioCheckRunner>().mockReturnValueOnce(blocked).mockReturnValue(runner);
    const { controller } = renderSheet(<AudioCheckSheet mode="full" onClose={() => undefined} createRunner={make} />);
    await user.click(screen.getByRole("button", { name: "Start the check" }));
    expect(await screen.findByRole("heading", { name: "Microphone is blocked" })).toHaveFocus();
    expect(controller.calls.micAllowed).toBe(0);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(blocked.dispose).toHaveBeenCalled();
    expect(runner.run).toHaveBeenCalled();
  });

  test("closing the sheet lets go of the microphone", async () => {
    const user = userEvent.setup();
    const runner = fakeRunner(QUIET_ROOM);
    const view = renderSheet(<AudioCheckSheet mode="mic" onClose={() => undefined} createRunner={() => runner} />);
    await user.click(screen.getByRole("button", { name: "Start the check" }));
    act(() => runner.step("quiet"));
    view.unmount();
    expect(runner.dispose).toHaveBeenCalled();
  });
});
