import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  analyseAudioCheck,
  type AudioCheckResult,
  type EchoVerdict,
  type MicVerdict,
  type NoiseKind,
  type NoiseVerdict,
  type SpeakerVerdict,
} from "../../core/audio-check";
import { createAudioCheck, SPEAK_MIN_MS, type AudioCheckRunner, type AudioCheckStep } from "../capture/audio-check";
import type { MicProcessing } from "../capture/mic";
import { useSessionController } from "../session/context";
import { announce } from "./announce";
import { IconMic, IconMissed, IconPartial, IconPause, IconPlay, IconSolid, IconWrong } from "./icons";
import { Sheet } from "./Sheet";

/**
 * The sound check, in a sheet: Settings opens the whole check (microphone and speaker), the new session's corner
 * opens it as a microphone check before Start. Both listen to the room and play the test hiss (it is how echo is
 * measured); the microphone check just leaves out the speaker's row and question.
 *
 * Nothing is announced while it records: a screen reader's voice would be measured as the room. The steps are said
 * before it starts, a tone marks when to read, and the result is announced once the microphone is off.
 *
 * The result is short on purpose (owner, 2026-12-13: "less text heavy and easy to understand and debug"): a headline,
 * one row each with a two or three word verdict, one line on what to do for each thing that needs fixing, and the
 * numbers behind it all, with what the browser turned on, under Measurements for anyone debugging.
 */
export type AudioCheckMode = "full" | "mic";

/** Something to read: about five seconds, in words any student knows how to say. */
export const READ_ALOUD = "Plants make their own food from sunlight, water and carbon dioxide. This is called photosynthesis.";

type Failure = "blocked" | "no-mic" | "unsupported" | "failed";
type Phase =
  | { kind: "intro" }
  | { kind: "running"; step: AudioCheckStep; runner: AudioCheckRunner }
  | { kind: "result"; result: AudioCheckResult; voice: Float32Array; processing: MicProcessing | null; runner: AudioCheckRunner }
  | { kind: "error"; failure: Failure };

const STEP_NUMBER: Record<Exclude<AudioCheckStep, "starting">, number> = { quiet: 1, speak: 2, echo: 3 };

type Mark = "good" | "some" | "bad" | "unknown";
const MARK_ICON: Record<Mark, ReactNode> = {
  good: <IconSolid />,
  some: <IconPartial />,
  bad: <IconWrong />,
  unknown: <IconMissed />,
};
const MARK_LABEL: Record<Mark, string> = { good: "Fine", some: "Could be better", bad: "A problem", unknown: "Not measured" };

interface Row {
  label: string;
  mark: Mark;
  verdict: string;
  /** One line on what to do, when there is something to do. */
  fix?: string;
}

const MIC_ROW: Record<MicVerdict, Omit<Row, "label">> = {
  good: { mark: "good", verdict: "Clear" },
  faint: { mark: "some", verdict: "Faint", fix: "Bring the phone closer and speak up a little." },
  loud: { mark: "some", verdict: "Too loud", fix: "Move the phone a little further away." },
  none: { mark: "bad", verdict: "Didn't hear you", fix: "Check the microphone isn't muted, covered, or the wrong one." },
};

function noiseRow(noise: NoiseVerdict, kind: NoiseKind | null): Omit<Row, "label"> {
  if (noise === "quiet") return { mark: "good", verdict: "Quiet" };
  if (kind === "changing") {
    return noise === "noisy"
      ? { mark: "bad", verdict: "Too noisy: voices", fix: "Move away from other voices or a TV." }
      : { mark: "some", verdict: "Some voices", fix: "Other voices may be picked up. Close the door." };
  }
  return noise === "noisy"
    ? { mark: "bad", verdict: "Too noisy: a hum", fix: "Turn off the fan or air conditioner, or move." }
    : { mark: "some", verdict: "A little hum", fix: "Turning the fan down would help." };
}

/** `speakerRow`: the speaker has its own row, which says what to do when the hisses weren't heard. */
function echoRow(echo: EchoVerdict, speaker: SpeakerVerdict, speakerRow: boolean): Omit<Row, "label"> {
  switch (echo) {
    case "fine":
      return { mark: "good", verdict: "Low" };
    case "some":
      return { mark: "some", verdict: "Some", fix: "Sit closer to the phone; soft furnishings help." };
    case "echoey":
      return { mark: "bad", verdict: "High", fix: "Try a smaller room, closer to the phone." };
    case "unknown":
      return {
        mark: "unknown",
        verdict: "Not measured",
        fix: speaker === "not-heard" && speakerRow ? undefined : "Turn the volume up to measure it.",
      };
  }
}

const SPEAKER_ROW: Record<SpeakerVerdict, Omit<Row, "label">> = {
  heard: { mark: "good", verdict: "Works" },
  "not-heard": { mark: "some", verdict: "Not heard", fix: "Turn the volume up. With headphones in, this is fine." },
  unknown: { mark: "unknown", verdict: "Not checked" },
};

const HEADLINE: Record<AudioCheckResult["overall"], { title: string; detail: string }> = {
  good: { title: "Good to go", detail: "Rewise hears you clearly." },
  fair: { title: "Should work", detail: "Rewise hears you. One change would help." },
  poor: { title: "Rewise may struggle to hear you here", detail: "Fix what's marked, then check again." },
};

/** What the student's answer to "did you hear it?" means, next to what the microphone heard. */
function speakerAnswer(heardByYou: boolean, speaker: SpeakerVerdict): string {
  if (heardByYou) return speaker === "not-heard" ? "Fine: probably through headphones." : "Speaker and microphone both work.";
  return speaker === "heard"
    ? "The speaker works: turn the volume up."
    : "Turn the volume up and check the phone isn't on silent.";
}

function failureOf(e: unknown): Failure {
  const name = e instanceof Error || e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") return "no-mic";
  if (name === "NotSupportedError") return "unsupported";
  return "failed";
}

const FAILURE_TEXT: Record<Failure, { title: string; detail: string }> = {
  blocked: {
    title: "Microphone is blocked",
    detail: "Allow the microphone for this site in your browser's settings, then check again.",
  },
  "no-mic": {
    title: "No microphone found",
    detail: "Rewise couldn't open a microphone. Check one is connected and no other app is using it.",
  },
  unsupported: {
    title: "This browser can't use the microphone",
    detail: "Open Rewise in Chrome, or in Safari on an iPhone, to check your sound.",
  },
  failed: { title: "The check couldn't run", detail: "Something went wrong opening the microphone. Try again." },
};

/** What to do once the check is done, in place of Done: carry on with, or start again, a paused session. */
export interface AudioCheckFollowUp {
  label: string;
  /** One line above it: what it will do. */
  note: string;
  onClick: () => void;
}

interface Props {
  mode: AudioCheckMode;
  onClose: () => void;
  followUp?: AudioCheckFollowUp;
  /** Tests pass a fake; the app uses the real microphone. */
  createRunner?: () => AudioCheckRunner;
}

export function AudioCheckSheet({ mode, onClose, followUp, createRunner = createAudioCheck }: Props) {
  const controller = useSessionController();
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });
  const runnerRef = useRef<AudioCheckRunner | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const full = mode === "full";

  useEffect(() => () => runnerRef.current?.dispose(), []);

  // A result or a failure takes focus, so a screen reader reads it from its heading.
  useEffect(() => {
    if (phase.kind === "result" || phase.kind === "error") headingRef.current?.focus({ preventScroll: true });
  }, [phase.kind]);

  /** Called inside the tap: the runner opens audio synchronously (iOS). */
  function start() {
    runnerRef.current?.dispose();
    const runner = createRunner();
    runnerRef.current = runner;
    const mine = () => runnerRef.current === runner;
    runner
      .run({
        echo: true,
        onStep: (step) => {
          if (!mine()) return;
          // Listening to the room means the browser gave the check the microphone: Start need not ask again.
          if (step === "quiet") controller.micAllowed();
          setPhase({ kind: "running", step, runner });
        },
      })
      .then((rec) => {
        if (!mine()) return;
        const result = analyseAudioCheck(rec);
        setPhase({ kind: "result", result, voice: rec.voice, processing: rec.processing, runner });
        announce(`Check finished. ${HEADLINE[result.overall].title}.`);
      })
      .catch((e: unknown) => {
        if (!mine() || (e instanceof Error && e.name === "AbortError")) return;
        setPhase({ kind: "error", failure: failureOf(e) });
      });
  }

  const title = full ? "Sound check" : "Microphone check";
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="sound-check">
        {phase.kind === "intro" && <Intro full={full} onStart={start} />}
        {phase.kind === "running" && <Running step={phase.step} runner={phase.runner} onCancel={onClose} />}
        {phase.kind === "error" && (
          <>
            <div className="stack">
              <h3 ref={headingRef} tabIndex={-1} className="sound-check__title">
                {FAILURE_TEXT[phase.failure].title}
              </h3>
              <p className="muted">{FAILURE_TEXT[phase.failure].detail}</p>
            </div>
            <div className="sound-check__actions">
              <button type="button" className="btn btn--primary" onClick={start}>
                Try again
              </button>
              <button type="button" className="btn btn--outline btn--block" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        )}
        {phase.kind === "result" && (
          <Result
            full={full}
            result={phase.result}
            voice={phase.voice}
            processing={phase.processing}
            runner={phase.runner}
            headingRef={headingRef}
            onAgain={start}
            onDone={onClose}
            followUp={followUp}
          />
        )}
      </div>
    </Sheet>
  );
}

function Intro({ full, onStart }: { full: boolean; onStart: () => void }) {
  return (
    <>
      <p className="muted">
        {full ? "Checks your microphone, speaker and room." : "Checks your microphone and room."} About 15 seconds, with
        the phone where it will be in a session.
      </p>
      <ol className="steps">
        <li>Stay quiet.</li>
        <li>After the tone, read a sentence aloud.</li>
        <li>Stay quiet for three short hisses.</li>
      </ol>
      <button type="button" className="btn btn--primary" onClick={onStart}>
        <IconMic />
        Start the check
      </button>
    </>
  );
}

const STEP_TEXT: Record<AudioCheckStep, { title: string; detail: string }> = {
  starting: { title: "Opening the microphone…", detail: "If your browser asks, allow the microphone." },
  quiet: { title: "Stay quiet", detail: "Listening to the room." },
  speak: { title: "Now read this aloud", detail: "In your normal voice, as you would explain a topic." },
  echo: { title: "Stay quiet", detail: "Playing three short hisses to measure the echo." },
};

function Running({ step, runner, onCancel }: { step: AudioCheckStep; runner: AudioCheckRunner; onCancel: () => void }) {
  const [canFinish, setCanFinish] = useState(false);
  useEffect(() => {
    if (step !== "speak") return;
    // The tone plays first (about 0.4 s), then the reading needs SPEAK_MIN_MS before it can end early.
    const id = window.setTimeout(() => setCanFinish(true), SPEAK_MIN_MS + 500);
    return () => {
      window.clearTimeout(id);
      setCanFinish(false);
    };
  }, [step]);

  return (
    <>
      <div className="stack">
        {step !== "starting" && (
          <p className="sound-check__count">
            Step {STEP_NUMBER[step]} of {Object.keys(STEP_NUMBER).length}
          </p>
        )}
        <h3 className="sound-check__title">{STEP_TEXT[step].title}</h3>
        <p className="muted">{STEP_TEXT[step].detail}</p>
      </div>
      {step === "speak" && <blockquote className="sound-check__read">{READ_ALOUD}</blockquote>}
      {step !== "starting" && <Meter runner={runner} />}
      <div className="sound-check__actions">
        {step === "speak" && (
          <button type="button" className="btn btn--primary" disabled={!canFinish} onClick={() => runner.doneSpeaking()}>
            I've finished reading
          </button>
        )}
        <button type="button" className="btn btn--outline btn--block" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

/** The microphone's level as a bar: ref and transform only, never React state per frame. */
function Meter({ runner }: { runner: AudioCheckRunner }) {
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const paint = () => {
      if (barRef.current) barRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, runner.level()))})`;
    };
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const id = window.setInterval(paint, 250);
      return () => window.clearInterval(id);
    }
    let raf = 0;
    const tick = () => {
      paint();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [runner]);
  return (
    <div className="sound-meter" aria-hidden="true">
      <div className="sound-meter__bar" ref={barRef} />
    </div>
  );
}

/** A number for Measurements: rounded, with its unit, or a dash when there is none. */
const num = (v: number | null | undefined, unit: string, digits = 0) =>
  v === null || v === undefined || !Number.isFinite(v) ? "–" : `${v.toFixed(digits)} ${unit}`;
const onOff = (v: boolean | null | undefined) => (v === true ? "On" : v === false ? "Off" : "Unknown");

/** The numbers behind the verdicts, for anyone debugging, with what they are judged against. */
function Measurements({ result, processing }: { result: AudioCheckResult; processing: MicProcessing | null }) {
  const m = result.measured;
  const rows: Array<[string, string]> = [
    ["Background", `${num(m.noiseDb, "dB")} (loud moments ${num(m.noiseLoudDb, "dB")})`],
    ["Background swing", `${num(m.noiseSpreadDb, "dB")} (10+ is voices or a TV)`],
    ["Your voice", num(m.voiceDb, "dB")],
    ["Voice over background", `${num(m.snrDb, "dB")} (good from 25)`],
    ["Clipping", `${(m.clippedShare * 100).toFixed(2)}% (a problem from 0.2%)`],
    ["Echo time (RT60)", `${num(m.rt60, "s", 2)} (fine under 0.6)`],
    ["Hisses heard", `${m.burstsHeard} of 3`],
    ["Raw room, for the hisses", num(m.rawNoiseDb, "dB")],
    ["Noise suppression", onOff(processing?.noiseSuppression)],
    ["Echo cancellation", onOff(processing?.echoCancellation)],
    ["Automatic gain", onOff(processing?.autoGainControl)],
    ["Microphone", [processing?.label, processing?.sampleRate ? `${processing.sampleRate} Hz` : null].filter(Boolean).join(", ") || "–"],
  ];
  return (
    <details className="sound-details">
      <summary>Measurements</summary>
      <dl className="sound-details__list">
        {rows.map(([k, v]) => (
          <div key={k} className="sound-details__row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Result({
  full,
  result,
  voice,
  processing,
  runner,
  headingRef,
  onAgain,
  onDone,
  followUp,
}: {
  followUp?: AudioCheckFollowUp;
  full: boolean;
  result: AudioCheckResult;
  voice: Float32Array;
  processing: MicProcessing | null;
  runner: AudioCheckRunner;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onAgain: () => void;
  onDone: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [heardByYou, setHeardByYou] = useState<boolean | null>(null);
  const rows: Row[] = [
    { label: "Microphone", ...MIC_ROW[result.mic] },
    { label: "Background noise", ...noiseRow(result.noise, result.noiseKind) },
    { label: "Echo", ...echoRow(result.echo, result.speaker, full) },
    ...(full ? [{ label: "Speaker", ...SPEAKER_ROW[result.speaker] }] : []),
  ];
  // The worst first: a problem before something that could be better.
  const fixes = rows
    .filter((r) => r.fix && r.mark !== "good")
    .sort((a, b) => Number(b.mark === "bad") - Number(a.mark === "bad"))
    .map((r) => r.fix!);

  async function playBack() {
    if (playing) {
      runner.stopPlaying();
      return;
    }
    setPlaying(true);
    await runner.play(voice);
    setPlaying(false);
  }

  return (
    <>
      <div className="stack">
        <h3 ref={headingRef} tabIndex={-1} className="sound-check__title" data-overall={result.overall}>
          {HEADLINE[result.overall].title}
        </h3>
        <p className="muted">{HEADLINE[result.overall].detail}</p>
      </div>
      <ul className="sound-results" aria-label="Results">
        {rows.map((r) => (
          <li key={r.label} className={`sound-result sound-result--${r.mark}`}>
            <span className="sound-result__mark" title={MARK_LABEL[r.mark]}>
              {MARK_ICON[r.mark]}
              <span className="visually-hidden">{MARK_LABEL[r.mark]}: </span>
            </span>
            <span className="sound-result__label">{r.label}</span>
            <span className="sound-result__verdict">{r.verdict}</span>
          </li>
        ))}
      </ul>

      {fixes.length > 0 && (
        <div className="sound-fixes">
          <h4 className="sound-fixes__title">To fix</h4>
          <ul className="sound-fixes__list">
            {fixes.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}

      {full && (
        <fieldset className="sound-question">
          <legend>Did you hear three short hisses?</legend>
          <div className="row">
            <button
              type="button"
              className="btn btn--outline btn--compact"
              aria-pressed={heardByYou === true}
              onClick={() => setHeardByYou(true)}
            >
              Yes
            </button>
            <button
              type="button"
              className="btn btn--outline btn--compact"
              aria-pressed={heardByYou === false}
              onClick={() => setHeardByYou(false)}
            >
              No
            </button>
          </div>
          {heardByYou !== null && <p className="small">{speakerAnswer(heardByYou, result.speaker)}</p>}
        </fieldset>
      )}

      <Measurements result={result} processing={processing} />

      <div className="sound-check__actions">
        {result.mic !== "none" && (
          <button type="button" className="btn btn--outline btn--block" onClick={() => void playBack()}>
            {playing ? <IconPause /> : <IconPlay />}
            {playing ? "Stop playing" : "Hear what Rewise heard"}
          </button>
        )}
        <button type="button" className="btn btn--outline btn--block" onClick={onAgain}>
          Check again
        </button>
        {followUp ? (
          <>
            <p className="small muted sound-check__next">
              {result.overall === "poor" ? "You can go on anyway, but Rewise may not hear you well. " : ""}
              {followUp.note}
            </p>
            <button type="button" className="btn btn--primary" onClick={followUp.onClick}>
              {followUp.label}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn--primary" onClick={onDone}>
            Done
          </button>
        )}
      </div>
    </>
  );
}
