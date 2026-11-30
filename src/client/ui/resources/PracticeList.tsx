import { useEffect, useId, useRef, useState } from "react";
import { PRACTICE_TYPES, type PracticeCheckResponse, type PracticeType } from "@shared/api";
import type { Level } from "@shared/level";
import type { Verdict } from "@shared/report";
import { blankMatches, writtenRight } from "../../../core/practice";
import { useSessionController } from "../../session/context";
import { VerdictIcon } from "../icons";
import { PRACTICE_TYPE_LABELS, questionsOnly, type PracticeItem } from "./practice";

type Result = PracticeCheckResponse & { checkedBy: "phone" | "rewise" };

const VERDICT_ICON: Record<Result["verdict"], Verdict> = { correct: "solid", partly: "partial", wrong: "wrong" };
const VERDICT_WORD: Record<Result["verdict"], string> = { correct: "Right.", partly: "Partly right.", wrong: "Not quite." };

const LETTERS = "ABCDEF";

/** What the right answer is, in words a student reads (and a screen reader speaks). */
function rightAnswer(item: PracticeItem): string {
  if (item.type === "mcq") {
    const i = Number(item.answer);
    return `${LETTERS[i]}) ${item.options[i] ?? ""}`;
  }
  if (item.type === "true-false") return item.answer === "true" ? "True" : "False";
  return item.answer;
}

interface QuestionProps {
  item: PracticeItem;
  n: number;
  level: Level;
  topic: string;
  onResult: (n: number, result: Result | null) => void;
}

function Question({ item, n, level, topic, onResult }: QuestionProps) {
  const controller = useSessionController();
  const [choice, setChoice] = useState<string>("");
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const abort = useRef<AbortController | null>(null);
  const id = useId();
  const choosing = item.type === "mcq" || item.type === "true-false";
  const written = item.type === "short" || item.type === "long" || item.type === "fill-blank";

  useEffect(() => () => abort.current?.abort(), []);
  // Focus moves to the result so a screen reader reads it straight away; it holds the Try again button.
  useEffect(() => {
    if (result || error) resultRef.current?.focus();
  }, [result, error]);

  function settle(r: Result) {
    setResult(r);
    onResult(n, r);
  }

  async function check() {
    setError(null);
    if (choosing) {
      if (!choice) return setEmpty(true);
      const ok = choice === item.answer;
      return settle({ verdict: ok ? "correct" : "wrong", feedback: item.why, checkedBy: "phone" });
    }
    const answer = text.trim();
    if (!answer) return setEmpty(true);
    // Right answers the phone can confirm (the blank's word, or every key word) need no model call.
    if (item.type === "fill-blank" ? blankMatches(answer, item.answer) : writtenRight(answer, item.answer, item.keyWords)) {
      return settle({ verdict: "correct", feedback: item.why || "That has the key idea.", checkedBy: "phone" });
    }
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setChecking(true);
    try {
      const r = await controller.checkPractice(
        { level, topic, type: item.type, question: item.question, modelAnswer: item.answer, answer: answer.slice(0, 4000) },
        ac.signal,
      );
      if (!ac.signal.aborted) settle({ ...r, checkedBy: "rewise" });
    } catch (e) {
      if (ac.signal.aborted) return;
      // A blank Rewise could not reach: the phone's own match already said no.
      if (item.type === "fill-blank") settle({ verdict: "wrong", feedback: item.why, checkedBy: "phone" });
      else setError(e instanceof Error && e.message ? e.message : "Rewise couldn't check this answer.");
    } finally {
      if (!ac.signal.aborted) setChecking(false);
    }
  }

  function retry() {
    setResult(null);
    setError(null);
    onResult(n, null);
    inputRef.current?.focus();
  }

  const locked = !!result || checking;
  const hintId = `${id}-hint`;
  const label = `Question ${n}, ${PRACTICE_TYPE_LABELS[item.type].toLowerCase()}`;

  return (
    <li>
      <div className="practice__item">
        <p className="practice__kind">{PRACTICE_TYPE_LABELS[item.type]}</p>
        {choosing ? (
          <fieldset className="practice__choices" disabled={locked} aria-describedby={empty ? hintId : undefined}>
            <legend className="practice__q">
              <span className="visually-hidden">{label}:</span> {item.question}
            </legend>
            {(item.type === "mcq" ? item.options : ["True", "False"]).map((opt, i) => {
              const value = item.type === "mcq" ? String(i) : opt.toLowerCase();
              const marked = result && (value === item.answer ? "right" : value === choice ? "picked" : null);
              return (
                <label key={value} className="practice__choice" data-mark={marked ?? undefined}>
                  <input
                    type="radio"
                    name={`${id}-choice`}
                    value={value}
                    checked={choice === value}
                    onChange={() => {
                      setChoice(value);
                      setEmpty(false);
                    }}
                  />
                  <span>
                    {item.type === "mcq" && <span className="practice__letter">{LETTERS[i]}</span>}
                    {opt}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ) : (
          <div className="field practice__field">
            <label className="practice__q" htmlFor={`${id}-answer`}>
              <span className="visually-hidden">{label}:</span> {item.question}
            </label>
            {item.type === "fill-blank" ? (
              <input
                ref={inputRef}
                id={`${id}-answer`}
                className="field__control"
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="The missing word"
                value={text}
                readOnly={locked}
                aria-describedby={empty ? hintId : undefined}
                onChange={(e) => {
                  setText(e.target.value);
                  setEmpty(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !locked) void check();
                }}
              />
            ) : (
              <textarea
                ref={inputRef}
                id={`${id}-answer`}
                className="field__control practice__text"
                rows={item.type === "long" ? 5 : 2}
                placeholder={item.type === "long" ? "Explain in a few sentences" : "Your answer"}
                value={text}
                readOnly={locked}
                aria-describedby={empty ? hintId : undefined}
                onChange={(e) => {
                  setText(e.target.value);
                  setEmpty(false);
                }}
              />
            )}
          </div>
        )}
        {empty && !result && (
          <p id={hintId} className="field__error">
            {choosing ? "Pick an answer first." : "Write an answer first."}
          </p>
        )}
        {!result && !error && (
          <button
            type="button"
            className="btn practice__check"
            onClick={() => void check()}
            disabled={checking}
            aria-busy={checking}
            aria-label={checking ? `Checking question ${n}` : `Check answer to question ${n}`}
          >
            {checking ? "Checking…" : "Check answer"}
          </button>
        )}
        {error && (
          <div className="practice__result" ref={resultRef} tabIndex={-1}>
            <p role="alert">{error}</p>
            <p>
              <strong>Model answer:</strong> {item.answer}
            </p>
            <button type="button" className="btn btn--outline practice__check" onClick={() => void check()}>
              Check again
            </button>
          </div>
        )}
        {result && (
          <div className={`practice__result group--${VERDICT_ICON[result.verdict]}`} ref={resultRef} tabIndex={-1}>
            <p className="practice__verdict">
              <VerdictIcon verdict={VERDICT_ICON[result.verdict]} />
              <span>
                {VERDICT_WORD[result.verdict]}
                {result.checkedBy === "phone" && result.verdict !== "correct" && <> The answer is {rightAnswer(item)}.</>}
              </span>
            </p>
            {result.feedback && <p>{result.feedback}</p>}
            {(item.type === "short" || item.type === "long" || (item.type === "fill-blank" && result.checkedBy === "rewise")) && (
              <p className="practice__model">
                <strong>Model answer:</strong> {item.answer}
              </p>
            )}
            {written && result.verdict !== "correct" && (
              <button type="button" className="btn btn--outline practice__check" onClick={retry} aria-label={`Try question ${n} again`}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

interface ListProps {
  items: PracticeItem[];
  level: Level;
  topic: string;
}

/** The questions, each answered and checked in place: choices on the phone, written answers by Rewise. */
export function PracticeList({ items, level, topic }: ListProps) {
  const [results, setResults] = useState<Record<number, Result>>({});
  const checked = Object.values(results);
  const right = checked.filter((r) => r.verdict === "correct").length;
  function onResult(n: number, r: Result | null) {
    setResults((all) => {
      const next = { ...all };
      if (r) next[n] = r;
      else delete next[n];
      return next;
    });
  }
  return (
    <>
      {/* role="list" restores list semantics that Safari drops when list-style is none (numbers are drawn in CSS). */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ol className="practice" role="list">
        {items.map((it, i) => (
          <Question key={i} item={it} n={i + 1} level={level} topic={topic} onResult={onResult} />
        ))}
      </ol>
      {checked.length > 0 && (
        <p className="practice__tally">
          {right} of {checked.length} checked {checked.length === 1 ? "answer" : "answers"} right
          {checked.length < items.length ? `, ${items.length - checked.length} to go` : ""}.
        </p>
      )}
    </>
  );
}

/** Picks the question types before any are written. Remembers the last choice on this device. */
export function PracticeTypePicker({ initial, onPick }: { initial: readonly PracticeType[]; onPick: (types: PracticeType[]) => void }) {
  const [picked, setPicked] = useState<PracticeType[]>([...initial]);
  const [empty, setEmpty] = useState(false);
  const hintId = useId();
  return (
    <form
      className="practice-pick"
      onSubmit={(e) => {
        e.preventDefault();
        if (!picked.length) return setEmpty(true);
        onPick(PRACTICE_TYPES.filter((t) => picked.includes(t)));
      }}
    >
      <fieldset aria-describedby={empty ? hintId : undefined}>
        <legend className="practice-pick__legend">What kind of questions?</legend>
        <p className="field__hint">Pick one or more. Rewise checks every answer.</p>
        <div className="practice-pick__options">
          {PRACTICE_TYPES.map((t) => (
            <label key={t} className="practice-pick__option">
              <input
                type="checkbox"
                checked={picked.includes(t)}
                onChange={(e) => {
                  setEmpty(false);
                  setPicked((p) => (e.target.checked ? [...p, t] : p.filter((x) => x !== t)));
                }}
              />
              <span>{PRACTICE_TYPE_LABELS[t]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {empty && (
        <p id={hintId} className="field__error" role="alert">
          Pick at least one kind of question.
        </p>
      )}
      <button type="submit" className="btn btn--block">
        Make questions
      </button>
    </form>
  );
}

/** Unparsed text: answers stay hidden behind a disclosure until the student asks. */
export function PracticeFallback({ text, done }: { text: string; done: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const visible = questionsOnly(text);
  const hasAnswers = visible !== text.trim();
  return (
    <>
      <p className="answer" aria-busy={!done}>
        {visible}
      </p>
      {done && hasAnswers && (
        <>
          <button type="button" className="btn btn--outline" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
            Show answers
          </button>
          <p id={panelId} className="answer" hidden={!open}>
            {text}
          </p>
        </>
      )}
    </>
  );
}
