import { useEffect, useId, useRef, useState } from "react";
import { MAX_TOLD_MEMORIES, MEMORY_KIND_LABELS, MEMORY_KIND_ORDER, MEMORY_TEXT_MAX } from "@shared/memory";
import { useMemory, useSessionController } from "../../session/context";
import { Sheet } from "../Sheet";
import { announce } from "../announce";
import { NoteList } from "./NoteList";

/**
 * "What Rewise knows about you": every note, grouped by kind, each with Forget; a switch to stop learning and using
 * them; a field to add a note in the student's own words; and Forget everything.
 */
export function MemorySheet({ onClose }: { onClose: () => void }) {
  const controller = useSessionController();
  const memory = useMemory();
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const forgetEverythingRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // The confirmation replaces the button that opened it: land on "Keep them" (the safe choice), and back again.
  useEffect(() => {
    if (confirming) keepRef.current?.focus({ preventScroll: true });
    else if (wasConfirming.current) forgetEverythingRef.current?.focus({ preventScroll: true });
    wasConfirming.current = confirming;
  }, [confirming]);
  const told = memory.notes.filter((m) => m.source === "student").length;
  const groups = MEMORY_KIND_ORDER.map((kind) => ({ kind, notes: memory.notes.filter((m) => m.kind === kind) })).filter(
    (g) => g.notes.length > 0,
  );

  async function toggle(enabled: boolean) {
    try {
      // No announcement: a switch says its own new state.
      await controller.memory.setEnabled(enabled);
    } catch {
      announce("Rewise couldn't save that. Try again.");
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await controller.memory.add(draft);
      setDraft("");
      setError(null);
      announce("Note added.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rewise couldn't add that note.");
    } finally {
      setBusy(false);
    }
  }

  async function forgetAll() {
    try {
      await controller.memory.forgetAll();
      wasConfirming.current = false;
      setConfirming(false);
      headingRef.current?.focus({ preventScroll: true });
      announce("Rewise forgot everything it knew about you.");
    } catch {
      announce("Rewise couldn't forget that. Try again.");
    }
  }

  return (
    <Sheet title="What Rewise knows about you" onClose={onClose}>
      <div className="memory">
        <p className="small">
          Rewise notes how you talk, explain and study, so its fixes, answers and recaps sound more like you. Notes are
          kept on this phone and sent only when Rewise writes something for you.
        </p>

        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={memory.enabled}
            aria-describedby={`${id}-state`}
            onChange={(e) => void toggle(e.target.checked)}
          />
          <span className="switch__track" aria-hidden="true" />
          <span className="switch__label">Learn from my sessions</span>
        </label>
        <p id={`${id}-state`} className="small muted">
          {memory.enabled
            ? "Rewise learns after each session and uses what it knows."
            : "Rewise isn't learning or using these notes. They stay until you forget them."}
        </p>

        <h3 ref={headingRef} tabIndex={-1} className="memory__heading">
          {memory.notes.length === 0 ? "No notes yet" : memory.notes.length === 1 ? "1 note" : `${memory.notes.length} notes`}
        </h3>
        {memory.notes.length === 0 && (
          <p className="small muted">After your next session, what Rewise notices about you shows up here.</p>
        )}
        {groups.map((g) => (
          <div key={g.kind} className="memory__group">
            <h4 className="memory__kind">{MEMORY_KIND_LABELS[g.kind]}</h4>
            <NoteList notes={g.notes} fallbackFocus={() => headingRef.current} />
          </div>
        ))}

        <form className="link-field" onSubmit={add} noValidate>
          <label htmlFor={`${id}-note`} className="link-field__label">
            Tell Rewise something about how you study
          </label>
          <div className="link-field__row">
            <input
              id={`${id}-note`}
              className="link-field__input"
              type="text"
              autoComplete="off"
              maxLength={MEMORY_TEXT_MAX}
              placeholder="For example: I'm preparing for the Class 10 boards"
              value={draft}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-err` : undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) setError(null);
              }}
            />
            <button type="submit" className="btn btn--outline" aria-disabled={busy || undefined}>
              Add note
            </button>
          </div>
          {error && (
            <p id={`${id}-err`} className="link-field__error" role="alert">
              {error}
            </p>
          )}
          {told >= MAX_TOLD_MEMORIES && (
            <p className="small muted">You have added {MAX_TOLD_MEMORIES} notes. Forget one to add another.</p>
          )}
        </form>

        {memory.notes.length > 0 &&
          (confirming ? (
            <div className="memory__confirm">
              <p className="small" id={`${id}-confirm`}>
                Forget all {memory.notes.length === 1 ? "1 note" : `${memory.notes.length} notes`}? This can't be undone.
              </p>
              <div className="row">
                <button type="button" className="btn btn--danger" aria-describedby={`${id}-confirm`} onClick={() => void forgetAll()}>
                  Forget all
                </button>
                <button type="button" className="btn btn--outline" ref={keepRef} onClick={() => setConfirming(false)}>
                  Keep them
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn--outline btn--block" ref={forgetEverythingRef} onClick={() => setConfirming(true)}>
              Forget everything
            </button>
          ))}
      </div>
      <button type="button" className="btn btn--outline btn--block" onClick={onClose}>
        Close
      </button>
    </Sheet>
  );
}
