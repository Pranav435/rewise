import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Category } from "@shared/library";
import { Sheet } from "../Sheet";
import { IconCheck, IconFolderPlus } from "../icons";

/** The message of a refused change, or a plain fallback. */
export const messageOf = (e: unknown): string =>
  e instanceof Error && e.message ? e.message : "Rewise couldn't save that. Try again.";

/**
 * One text field and a save button: a new category, renaming a category, renaming a session. A refusal (a name
 * already used, too long, a failed save) shows under the field and the sheet stays open.
 */
export function NameSheet({
  title,
  label,
  hint,
  initial = "",
  maxLength,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  hint?: string;
  initial?: string;
  maxLength: number;
  submitLabel: string;
  /** Resolves when saved (the sheet then closes); rejects with a message to show. */
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  // The sheet exists to fill in this one field. Runs after the Sheet's own effect (children first), which focuses the
  // panel and remembers what opened it; selecting the text makes renaming one tap.
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  const described = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="stack-form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={inputId}>
            {label}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="field__control"
            value={value}
            maxLength={maxLength}
            autoComplete="off"
            enterKeyHint="done"
            aria-invalid={error ? true : undefined}
            aria-describedby={described}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
          />
          {hint && (
            <p id={hintId} className="field__hint">
              {hint}
            </p>
          )}
          {error && (
            <p id={errorId} className="field__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <button type="submit" className="btn btn--block" disabled={busy}>
          {submitLabel}
        </button>
      </form>
    </Sheet>
  );
}

/** Where a session goes: one of the student's categories, out of any, or a category made on the spot. */
export function MoveSheet({
  sessionTitle,
  categories,
  current,
  onMove,
  onNewCategory,
  onClose,
}: {
  sessionTitle: string;
  categories: readonly Category[];
  /** The category it is in now (null: none). */
  current: string | null;
  onMove: (categoryId: string | null) => void;
  onNewCategory: () => void;
  onClose: () => void;
}) {
  const options: Array<{ id: string | null; name: string }> = [...categories, { id: null, name: "Uncategorised" }];
  return (
    <Sheet title="Move to a category" subtitle={sessionTitle} onClose={onClose}>
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops list semantics when list-style is none */}
      <ul className="pick-list" role="list">
        {options.map((o) => {
          const here = o.id === current;
          return (
            <li key={o.id ?? "none"}>
              <button
                type="button"
                className="pick"
                aria-current={here ? "true" : undefined}
                onClick={() => (here ? onClose() : onMove(o.id))}
              >
                <span className="pick__name">{o.name}</span>
                {here && (
                  <span className="pick__here">
                    <IconCheck />
                    <span className="visually-hidden">(where it is now)</span>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="btn btn--outline btn--block" onClick={onNewCategory}>
        <IconFolderPlus />
        New category
      </button>
    </Sheet>
  );
}

/** Deleting a category never deletes a session: they go back to Uncategorised. */
export function DeleteCategorySheet({
  category,
  count,
  onConfirm,
  onClose,
}: {
  category: Category;
  count: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const sessions = count === 1 ? "Its 1 session moves" : `Its ${count} sessions move`;
  return (
    <Sheet title={`Delete “${category.name}”?`} onClose={onClose} showClose={false}>
      <p className="muted">
        {count > 0 ? `${sessions} to Uncategorised. ` : ""}No session is deleted.
      </p>
      <div className="stack">
        <button type="button" className="btn btn--danger btn--block" onClick={onConfirm}>
          Delete category
        </button>
        <button type="button" className="btn btn--outline btn--block" onClick={onClose}>
          Keep it
        </button>
      </div>
    </Sheet>
  );
}
