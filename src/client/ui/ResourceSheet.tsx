import { useEffect, useRef, useState } from "react";
import { PRACTICE_TYPES, PracticeTypeSchema, type PracticeType, type ResourceRequest } from "@shared/api";
import { likelyRecapLang, type LanguageProfile } from "@shared/language";
import type { Level } from "@shared/level";
import type { MaterialDigest } from "@shared/material";
import type { KeyPoint, Report, Topic } from "@shared/report";
import type { AudioPlayerOptions, RecapPlayerOptions } from "../audio/recap-player";
import { piperVoices, type NeuralVoices } from "../audio/piper/client";
import { useSessionController } from "../session/context";
import { Sheet } from "./Sheet";
import { announce } from "./announce";
import { VerdictIcon } from "./icons";
import { PracticeFallback, PracticeList, PracticeTypePicker } from "./resources/PracticeList";
import { RecapView } from "./resources/RecapView";
import { onlyTypes, parsePractice } from "./resources/practice";

const TYPES_KEY = "rewise:practice-types";
const DEFAULT_TYPES: PracticeType[] = ["mcq", "short"];

/** The question types this device last asked for (a per-device convenience). */
function savedTypes(): PracticeType[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TYPES_KEY) ?? "null");
    const types = Array.isArray(raw) ? raw.filter((t) => PracticeTypeSchema.safeParse(t).success) : [];
    return types.length ? PRACTICE_TYPES.filter((t) => types.includes(t)) : DEFAULT_TYPES;
  } catch {
    return DEFAULT_TYPES;
  }
}

function saveTypes(types: PracticeType[]): void {
  try {
    localStorage.setItem(TYPES_KEY, JSON.stringify(types));
  } catch {
    // Private mode or blocked storage: the picker starts from the default next time.
  }
}

export type ResourceSpec =
  | { kind: "exam-answer"; topic: Topic }
  | { kind: "gap-fix"; topic: Topic; keyPoint: KeyPoint }
  | { kind: "practice"; topic: Topic }
  | { kind: "recap"; report: Report };

interface Props {
  spec: ResourceSpec;
  level: Level;
  transcript: string;
  /** The session's language mix, measured from its segments; resources are written in the same mix. */
  language?: LanguageProfile;
  material: MaterialDigest | null;
  onClose: () => void;
  /** Tests inject a fake speechSynthesis; undefined uses the browser's. */
  speech?: RecapPlayerOptions | null;
  /** Tests inject a fake audio element for the neural voice; undefined uses the browser's. */
  audio?: AudioPlayerOptions | null;
  /** Tests inject fake neural voices; undefined uses Piper when this browser can run it. */
  neural?: NeuralVoices | null;
}

const COPY = {
  "exam-answer": {
    ready: "Exam-ready answer is ready.",
    busy: "Preparing your answer",
    fail: "Rewise couldn't make this answer.",
  },
  "gap-fix": {
    ready: "Gap fix is ready.",
    busy: "Preparing your gap fix",
    fail: "Rewise couldn't make this gap fix.",
  },
  practice: {
    ready: "Practice questions are ready.",
    busy: "Preparing your questions",
    fail: "Rewise couldn't make these questions.",
  },
  recap: {
    ready: "Recap is ready.",
    busy: "Preparing your recap",
    fail: "Rewise couldn't make this recap.",
  },
} as const;

function titleOf(spec: ResourceSpec): string {
  switch (spec.kind) {
    case "exam-answer":
      return "Exam-ready answer";
    case "gap-fix":
      return "Fix this gap";
    case "practice":
      return "Practice questions";
    case "recap":
      return "2-minute recap";
  }
}

function subtitleOf(spec: ResourceSpec): string | undefined {
  return spec.kind === "recap" ? undefined : spec.topic.title;
}

function toRequest(
  spec: ResourceSpec,
  base: { level: Level; transcript: string; material: MaterialDigest | null; language?: LanguageProfile },
  types: PracticeType[] | null,
): ResourceRequest {
  switch (spec.kind) {
    case "exam-answer":
      return { kind: "exam-answer", topic: spec.topic, ...base };
    case "gap-fix":
      return {
        kind: "gap-fix",
        topic: spec.topic,
        keyPointId: spec.keyPoint.id,
        ...base,
      };
    case "practice":
      return { kind: "practice", topic: spec.topic, ...(types ? { types } : {}), ...base };
    case "recap":
      return { kind: "recap", report: spec.report, ...base };
  }
}

/** Streams one resource (exam-ready answer, gap fix, practice questions or audio recap) into a bottom sheet. */
export default function ResourceSheet({
  spec,
  level,
  transcript,
  language,
  material,
  onClose,
  speech,
  audio,
  neural,
}: Props) {
  const controller = useSessionController();
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const copy = COPY[spec.kind];
  const stopRecap = useRef<(() => void) | null>(null);
  // Practice first asks which kinds of question; nothing is written until the student picks.
  const [types, setTypes] = useState<PracticeType[] | null>(null);
  const picking = spec.kind === "practice" && !types;

  // A recap is read aloud: start downloading its voice now, while the text is still being written.
  const isRecap = spec.kind === "recap";
  useEffect(() => {
    const lang = isRecap ? likelyRecapLang(language) : null;
    if (lang) (neural === undefined ? piperVoices() : neural)?.warm(lang);
  }, [isRecap, neural, language]);

  useEffect(() => {
    if (picking) return;
    const ac = new AbortController();
    let live = true;
    announce(copy.busy);
    void (async () => {
      let got = "";
      try {
        for await (const chunk of controller.streamResource(
          toRequest(spec, { level, transcript, material, ...(language ? { language } : {}) }, types),
          ac.signal,
        )) {
          if (!live) return;
          got += chunk;
          setText((t) => t + chunk);
        }
        if (!live) return;
        if (!got.trim()) throw new Error("empty");
        setDone(true);
        // The recap announces itself once its voice is ready (RecapView readyMessage), when Play works.
        if (spec.kind !== "recap") announce(copy.ready);
      } catch {
        if (!live || ac.signal.aborted) return;
        setError(copy.fail);
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [controller, spec, level, transcript, language, material, attempt, copy, picking, types]);

  function retry() {
    setText("");
    setError(null);
    setDone(false);
    setAttempt((a) => a + 1);
  }

  function newQuestions() {
    setText("");
    setError(null);
    setDone(false);
    setTypes(null);
  }

  let body;
  if (picking) {
    body = (
      <PracticeTypePicker
        initial={savedTypes()}
        onPick={(t) => {
          saveTypes(t);
          setTypes(t);
        }}
      />
    );
  } else if (error) {
    body = (
      <>
        <p role="alert">{error}</p>
        <button type="button" className="btn" onClick={retry}>
          Try again
        </button>
      </>
    );
  } else if (!text) {
    body = (
      <div className="stack" aria-hidden="true">
        <span className="skel" />
        <span className="skel" />
        <span className="skel skel--w80" />
        <span className="skel skel--w60" />
      </div>
    );
  } else if (spec.kind === "practice") {
    const parsed = done ? parsePractice(text) : null;
    const items = parsed ? onlyTypes(parsed, types) : null;
    body = (
      <>
        {items ? (
          <PracticeList items={items} level={level} topic={spec.topic.title} />
        ) : done ? (
          <PracticeFallback text={text} done={done} />
        ) : (
          <p className="answer" aria-busy="true">
            Writing your questions…
          </p>
        )}
        {done && (
          <button type="button" className="btn btn--outline btn--block" onClick={newQuestions}>
            New questions
          </button>
        )}
      </>
    );
  } else if (spec.kind === "recap" && done) {
    body = (
      <RecapView
        text={text}
        language={language}
        speech={speech}
        audio={audio}
        {...(neural !== undefined ? { neural } : {})}
        stopRef={stopRecap}
        readyMessage={copy.ready}
      />
    );
  } else {
    body = (
      <p className="answer" aria-busy={!done}>
        {text}
      </p>
    );
  }

  return (
    <Sheet title={titleOf(spec)} subtitle={subtitleOf(spec)} onClose={onClose}>
      {spec.kind === "gap-fix" && (
        <p className={`gap-focus kp__gap group--${spec.keyPoint.verdict}`}>
          <VerdictIcon verdict={spec.keyPoint.verdict} />
          <span>{spec.keyPoint.statement}</span>
        </p>
      )}
      {body}
      {!text && !error && !picking && <span className="visually-hidden">{copy.busy}</span>}
      <button
        type="button"
        className="btn btn--outline btn--block"
        onClick={() => {
          stopRecap.current?.();
          onClose();
        }}
      >
        Close
      </button>
    </Sheet>
  );
}
