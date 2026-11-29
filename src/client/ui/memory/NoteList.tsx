import { useRef } from "react";
import type { Memory } from "@shared/memory";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";

/** "From 3 sessions", "You added this". */
export function noteMeta(note: Memory): string {
  if (note.source === "student") return "You added this";
  const n = note.sessionIds.length;
  return n <= 1 ? "From 1 session" : `From ${n} sessions`;
}

interface Props {
  notes: readonly Memory[];
  /** Extra line per note (the report marks "New" and "Seen again"). Defaults to noteMeta. */
  meta?: (note: Memory) => string;
  /** Receives focus when the last note in the list is forgotten. */
  fallbackFocus: () => HTMLElement | null;
}

/**
 * Notes with a Forget button each. Forgetting moves focus to the next note's button (or the previous one, or
 * `fallbackFocus` when none is left) and says "Forgotten", so a screen reader user never lands on nothing.
 */
export function NoteList({ notes, meta = noteMeta, fallbackFocus }: Props) {
  const controller = useSessionController();
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  async function forget(index: number) {
    const note = notes[index];
    if (!note) return;
    const next = notes[index + 1] ?? notes[index - 1];
    try {
      await controller.memory.forget(note.id);
    } catch {
      announce("Rewise couldn't forget that. Try again.");
      return;
    }
    const target = (next && buttons.current.get(next.id)) || fallbackFocus();
    target?.focus({ preventScroll: true });
    announce("Forgotten.");
  }

  return (
    // role="list" restores list semantics that Safari drops when list-style is none.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="note-list" role="list">
      {notes.map((note, i) => (
        <li key={note.id} className="note">
          <span className="note__text">{note.text}</span>
          <span className="note__foot">
            <span className="note__meta">{meta(note)}</span>
            <button
              type="button"
              className="btn btn--quiet note__forget"
              aria-label={`Forget: ${note.text}`}
              ref={(el) => {
                if (el) buttons.current.set(note.id, el);
                else buttons.current.delete(note.id);
              }}
              onClick={() => void forget(i)}
            >
              Forget
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}
