import { useId, useState } from "react";
import type { PracticeItem } from "./practice";

function Question({ item }: { item: PracticeItem }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <li>
      <div className="practice__item">
        <p>{item.question}</p>
        <button
          type="button"
          className="btn btn--outline practice__toggle"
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
        <Question key={i} item={it} />
      ))}
    </ol>
  );
}
