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
import { useTool } from "./resources/use-tools";
import { formatWhen } from "./history/format";
import { toolKeyOf } from "@shared/study-tools";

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
  /** The report's session: what is made is kept with it, and shown again the next time it is opened. */
  sessionId: string | null;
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
    again: "Rewise couldn't make a new answer. This is the one you had.",
    background: "You can close this. Rewise keeps writing, and it will be here when you come back.",
  },
  "gap-fix": {
    ready: "Gap fix is ready.",
    busy: "Preparing your gap fix",
    fail: "Rewise couldn't make this gap fix.",
    again: "Rewise couldn't make a new gap fix. This is the one you had.",
    background: "You can close this. Rewise keeps writing, and it will be here when you come back.",
  },
  practice: {
    ready: "Practice questions are ready.",
    busy: "Preparing your questions",
    fail: "Rewise couldn't make these questions.",
    again: "Rewise couldn't make new questions. These are the ones you had.",
    background: "You can close this. Rewise keeps writing, and they will be here when you come back.",
  },
  recap: {
    ready: "Recap is ready.",
    busy: "Preparing your recap",
    fail: "Rewise couldn't make this recap.",
    again: "Rewise couldn't make a new recap. This is the one you had.",
    background: "You can close this. Rewise keeps writing, and it will be here when you come back.",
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

/** The key the spec's tool is kept under (src/shared/study-tools.ts). */
function keyOf(spec: ResourceSpec): string {
  switch (spec.kind) {
    case "recap":
      return toolKeyOf("recap");
    case "gap-fix":
      return toolKeyOf("gap-fix", spec.topic.id, spec.keyPoint.id);
    default:
      return toolKeyOf(spec.kind, spec.topic.id);
  }
}

/**
 * One study tool (exam-ready answer, gap fix, practice questions or audio recap) in a bottom sheet. It is made in the
 * background (controller.tools): closing the sheet does not stop it, and once made it is kept with the session and shown
 * from there the next time, until the student asks for a new one.
 */
export default function ResourceSheet({
  spec,
  sessionId,
  level,
  transcript,
  language,
  material,
  onClose,
  speech,
  audio,
  neural,
}: Props) {
  const { tools } = useSessionController();
  const sid = sessionId ?? "unsaved";
  const key = keyOf(spec);
  const { state, loaded } = useTool(sid, key);
  const copy = COPY[spec.kind];
  const stopRecap = useRef<(() => void) | null>(null);
  // Practice first asks which kinds of question: when none were made yet, and for "New questions".
  const [choosing, setChoosing] = useState(false);
  const picking = spec.kind === "practice" && loaded && (choosing || (!state.saved && !state.making && !state.failed));

  // A recap is read aloud: start downloading its voice now, while the text is still being written.
  const isRecap = spec.kind === "recap";
  useEffect(() => {
    const lang = isRecap ? likelyRecapLang(language) : null;
    if (lang) (neural === undefined ? piperVoices() : neural)?.warm(lang);
  }, [isRecap, neural, language]);

  function make(types: PracticeType[] | null) {
    stopRecap.current?.();
    announce(copy.busy);
    tools.make(sid, toRequest(spec, { level, transcript, material, ...(language ? { language } : {}) }, types));
  }

  // Opened with nothing made yet (or the last try failed): make it now. Practice waits for the student's pick.
  const opened = useRef(false);
  useEffect(() => {
    if (!loaded || opened.current) return;
    opened.current = true;
    if (spec.kind !== "practice" && !state.saved && !state.making) make(null);
    // Only once, when the saved tools are known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // Made while the sheet is open: say so (the recap says so itself once its voice is ready, when Play works).
  const wasMaking = useRef(state.making !== null);
  useEffect(() => {
    const was = wasMaking.current;
    wasMaking.current = state.making !== null;
    if (was && !state.making && !state.failed && spec.kind !== "recap") announce(copy.ready);
  }, [state.making, state.failed, spec.kind, copy]);

  const making = state.making;
  const saved = state.saved;
  const text = making ? making.text : (saved?.text ?? "");
  const done = !making && !!saved;
  const types = making ? (making.types ?? null) : (saved?.types ?? null);

  const again =
    spec.kind === "practice" ? (
      <button type="button" className="btn btn--outline btn--block" onClick={() => setChoosing(true)}>
        New questions
      </button>
    ) : (
      <button type="button" className="btn btn--outline btn--block" onClick={() => make(null)}>
        Regenerate
      </button>
    );

  let body;
  if (!loaded) {
    body = <Skeleton />;
  } else if (picking) {
    body = (
      <>
        <PracticeTypePicker
          initial={savedTypes()}
          onPick={(t) => {
            saveTypes(t);
            setChoosing(false);
            make(t);
          }}
        />
        {choosing && saved && (
          <button type="button" className="btn btn--outline btn--block" onClick={() => setChoosing(false)}>
            Keep these questions
          </button>
        )}
      </>
    );
  } else if (state.failed && !saved) {
    body = (
      <>
        <p role="alert">{copy.fail}</p>
        <button type="button" className="btn" onClick={() => (spec.kind === "practice" ? setChoosing(true) : make(null))}>
          Try again
        </button>
      </>
    );
  } else if (!text) {
    body = (
      <>
        <Skeleton />
        {making && <p className="resource-note">{copy.background}</p>}
      </>
    );
  } else {
    let content;
    if (spec.kind === "practice") {
      const parsed = done ? parsePractice(text) : null;
      const items = parsed ? onlyTypes(parsed, types) : null;
      content = items ? (
        <PracticeList key={saved?.madeAt} items={items} level={level} topic={spec.topic.title} />
      ) : done ? (
        <PracticeFallback text={text} done={done} />
      ) : (
        <p className="answer" aria-busy="true">
          Writing your questions…
        </p>
      );
    } else if (spec.kind === "recap" && done) {
      content = (
        <RecapView
          key={saved?.madeAt}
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
      content = (
        <p className="answer" aria-busy={!done}>
          {text}
        </p>
      );
    }
    body = (
      <>
        {state.failed && (
          <p className="resource-note" role="alert">
            {copy.again}
          </p>
        )}
        {content}
        {making && <p className="resource-note">{copy.background}</p>}
        {done && saved && (
          <div className="resource-made">
            <p className="resource-note">
              {sid.startsWith("sample-") ? "Made" : "Saved with this session · made"} {formatWhen(saved.madeAt)}
            </p>
            {again}
          </div>
        )}
      </>
    );
  }

  return (
    <Sheet title={titleOf(spec)} subtitle={subtitleOf(spec)} onClose={close}>
      {spec.kind === "gap-fix" && (
        <p className={`gap-focus kp__gap group--${spec.keyPoint.verdict}`}>
          <VerdictIcon verdict={spec.keyPoint.verdict} />
          <span>{spec.keyPoint.statement}</span>
        </p>
      )}
      {body}
      {(!loaded || (!text && !state.failed && !picking)) && <span className="visually-hidden">{copy.busy}</span>}
      <button type="button" className="btn btn--outline btn--block" onClick={close}>
        Close
      </button>
    </Sheet>
  );

  /** Closing never stops a tool being made: it carries on and is kept with the session. */
  function close() {
    stopRecap.current?.();
    onClose();
  }
}

function Skeleton() {
  return (
    <div className="stack" aria-hidden="true">
      <span className="skel" />
      <span className="skel" />
      <span className="skel skel--w80" />
      <span className="skel skel--w60" />
    </div>
  );
}
