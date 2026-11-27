import { useId, useState } from "react";
import { questionsOnly, type PracticeItem } from "./practice";

function Question({ item, n }: { item: PracticeItem; n: number }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <li>
      <div className="practice__item">
        <p>{item.question}</p>
        <button
          type="button"
          className="btn btn--outline practice__toggle"
          aria-label={`Show answer to question ${n}`}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
        >
          Show answer
          <span className="practice__chevron" aria-hidden="true" />
        </button>
        <p id={panelId} className="practice__answer" hidden={!open}>
          {item.answer}
        </p>
      </div>
    </li>
  );
}

export function PracticeList({ items }: { items: PracticeItem[] }) {
  return (
    <ol className="practice">
      {items.map((it, i) => (
        <Question key={i} item={it} n={i + 1} />
      ))}
    </ol>
  );
}

/** Unparsed text: answers stay hidden behind a disclosure until the student asks. */
export function PracticeFallback({
  text,
  done,
}: {
  text: string;
  done: boolean;
}) {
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
          <button
            type="button"
            className="btn btn--outline"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
          >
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
