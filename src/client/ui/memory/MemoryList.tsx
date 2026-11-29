import { useRef } from "react";
import type { Memory } from "@shared/memory";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";

export const memoriesCount = (n: number): string => (n === 1 ? "1 memory" : `${n} memories`);

/** "From 3 sessions", "You added this". */
export function memoryMeta(memory: Memory): string {
  if (memory.source === "student") return "You added this";
  const n = memory.sessionIds.length;
  return n <= 1 ? "From 1 session" : `From ${n} sessions`;
}

interface Props {
  items: readonly Memory[];
  /** Extra line per memory (the report marks "New" and "Seen again"). Defaults to memoryMeta. */
  meta?: (memory: Memory) => string;
  /** Receives focus when the last memory in the list is forgotten. */
  fallbackFocus: () => HTMLElement | null;
}

/**
 * Memories with a Forget button each. Forgetting moves focus to the next one's button (or the previous one, or
 * `fallbackFocus` when none is left) and says "Forgotten", so a screen reader user never lands on nothing.
 */
export function MemoryList({ items, meta = memoryMeta, fallbackFocus }: Props) {
  const controller = useSessionController();
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  async function forget(index: number) {
    const memory = items[index];
    if (!memory) return;
    const next = items[index + 1] ?? items[index - 1];
    try {
      await controller.memory.forget(memory.id);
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
    <ul className="memory-list" role="list">
      {items.map((memory, i) => (
        <li key={memory.id} className="memory-item">
          <span className="memory-item__text">{memory.text}</span>
          <span className="memory-item__foot">
            <span className="memory-item__meta">{meta(memory)}</span>
            <button
              type="button"
              className="btn btn--quiet memory-item__forget"
              aria-label={`Forget: ${memory.text}`}
              ref={(el) => {
                if (el) buttons.current.set(memory.id, el);
                else buttons.current.delete(memory.id);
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
