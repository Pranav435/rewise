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
import { createAudioCheck, QUIET_MS, SPEAK_MIN_MS, type AudioCheckRunner, type AudioCheckStep } from "../capture/audio-check";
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
 */
export type AudioCheckMode = "full" | "mic";

/** Something to read: about five seconds, in words any student knows how to say. */
export const READ_ALOUD = "Plants make their own food from sunlight, water and carbon dioxide. This is called photosynthesis.";

type Failure = "blocked" | "no-mic" | "unsupported" | "failed";
type Phase =
  | { kind: "intro" }
  | { kind: "running"; step: AudioCheckStep; runner: AudioCheckRunner }
  | { kind: "result"; result: AudioCheckResult; voice: Float32Array; runner: AudioCheckRunner }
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
  tip?: string;
}

const MIC_ROW: Record<MicVerdict, Omit<Row, "label">> = {
  good: { mark: "good", verdict: "Hears you clearly" },
  faint: {
    mark: "some",
    verdict: "Your voice is faint",
    tip: "Bring the phone closer, on the desk in front of you, and speak up a little.",
  },
  loud: {
    mark: "some",
    verdict: "Too loud: your voice distorts",
    tip: "Move the phone a little further away, or speak a little more softly.",
  },
  none: {
    mark: "bad",
    verdict: "Didn't hear you",
    tip: "Check the microphone isn't muted or covered. On a computer, check the right microphone is chosen for this site.",
  },
};

function noiseRow(noise: NoiseVerdict, kind: NoiseKind | null): Omit<Row, "label"> {
  if (noise === "quiet") return { mark: "good", verdict: "Quiet" };
  if (kind === "changing") {
    return noise === "noisy"
      ? {
          mark: "bad",
          verdict: "Too noisy: voices or sounds nearby",
          tip: "Other voices or a TV this loud can be written down as yours. Find a quieter spot before you start.",
        }
      : {
          mark: "some",
          verdict: "Some sounds nearby",
          tip: "Voices, a TV or traffic? Rewise may pick up other people's words. Close the door or move somewhere quieter.",
        };
  }
  return noise === "noisy"
    ? {
        mark: "bad",
        verdict: "Too noisy: a loud hum",
        tip: "Turn off the fan or air conditioner, or move somewhere quieter. At this level it can drown your words.",
      }
    : {
        mark: "some",
        verdict: "A steady hum",
        tip: "A fan or an air conditioner? Rewise copes with a steady hum, but turning it down helps.",
      };
}

function echoRow(echo: EchoVerdict, speaker: SpeakerVerdict): Omit<Row, "label"> {
  switch (echo) {
    case "fine":
      return { mark: "good", verdict: "Little echo" };
    case "some":
      return {
        mark: "some",
        verdict: "A bit echoey",
        tip: "Soft things around you, like curtains, a bed or cushions, cut echo. So does sitting closer to the phone.",
      };
    case "echoey":
      return {
        mark: "bad",
        verdict: "Very echoey",
        tip: "Bare walls and hard floors blur your words. Try a smaller room with soft furnishings, and sit closer to the phone.",
      };
    case "unknown":
      return {
        mark: "unknown",
        verdict: "Couldn't measure",
        tip:
          speaker === "not-heard"
            ? "The test sound didn't reach the microphone, so echo couldn't be measured."
            : "The test sound was too quiet against the background. Turn the volume up and check again.",
      };
  }
}

const SPEAKER_ROW: Record<SpeakerVerdict, Omit<Row, "label">> = {
  heard: { mark: "good", verdict: "Works: the microphone heard it" },
  "not-heard": {
    mark: "some",
    verdict: "The microphone didn't hear it",
    tip: "Turn the volume up and check the phone isn't on silent. With headphones in, this is expected.",
  },
  unknown: { mark: "unknown", verdict: "Not checked" },
};

const HEADLINE: Record<AudioCheckResult["overall"], { title: string; detail: string }> = {
  good: { title: "Good to go", detail: "Rewise should hear you clearly here." },
  fair: { title: "Usable, but could be better", detail: "Rewise should hear you. The tips below will help it hear you better." },
  poor: { title: "Rewise may struggle to hear you here", detail: "Fix what's marked below, then check again." },
};

/** What the student's answer to "did you hear it?" means, next to what the microphone heard. */
function speakerAnswer(heardByYou: boolean, speaker: SpeakerVerdict): string {
  if (heardByYou) {
    return speaker === "not-heard"
      ? "Then sound reaches you, probably through headphones. That's fine."
      : "Your speaker and microphone both work.";
  }
  return speaker === "heard"
    ? "The microphone heard it, so the speaker works. Turn the volume up to hear Talk it through and the recap."
    : "Turn the volume up, and check the phone isn't on silent or sending sound to headphones. Then check again.";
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
        setPhase({ kind: "result", result, voice: rec.voice, runner });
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
        {full
          ? "Checks that Rewise can hear you and you can hear Rewise, and whether the room is too noisy or echoey. It takes about 15 seconds."
          : "Checks that Rewise can hear you, and whether the room is too noisy or echoey. It takes about 15 seconds."}
      </p>
      <p className="small muted">Put the phone where it will be during a session first.</p>
      <ol className="steps">
        <li>Stay quiet for {QUIET_MS / 1000} seconds while Rewise listens to the room.</li>
        <li>When you hear a short tone, read a sentence aloud.</li>
        <li>
          Stay quiet while Rewise plays three short hisses{full ? " through the speaker" : ""}, to measure the room's echo.
        </li>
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

function Result({
  full,
  result,
  voice,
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
    { label: "Echo", ...echoRow(result.echo, result.speaker) },
    ...(full ? [{ label: "Speaker", ...SPEAKER_ROW[result.speaker] }] : []),
  ];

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
            <span className="sound-result__text">
              <span className="sound-result__head">
                <span className="sound-result__label">{r.label}</span>
                <span className="sound-result__verdict">{r.verdict}</span>
              </span>
              {r.tip && <span className="sound-result__tip">{r.tip}</span>}
            </span>
          </li>
        ))}
      </ul>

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

      <div className="sound-check__actions">
        {result.mic !== "none" && (
          <button type="button" className="btn btn--outline btn--block" onClick={() => void playBack()}>
            {playing ? <IconPause /> : <IconPlay />}
            {playing ? "Stop playing" : "Hear your recording"}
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
