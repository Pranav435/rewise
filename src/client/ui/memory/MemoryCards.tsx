import { useRef, useState } from "react";
import type { Memory } from "@shared/memory";
import { useMemory } from "../../session/context";
import { IconBulb } from "../icons";
import { MemorySheet } from "./MemorySheet";
import { NoteList } from "./NoteList";

const HOME_NOTES = 3;
const notesCount = (n: number): string => (n === 1 ? "1 note" : `${n} notes`);

/**
 * Home: a glance at what Rewise knows, and the way in to manage it. `visible` hides only the card: an open sheet stays
 * open whatever happens inside it (Forget everything can take away the reason the card was shown).
 */
export function MemoryCard({ visible }: { visible: boolean }) {
  const memory = useMemory();
  const [open, setOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const newest = memory.notes.slice(0, HOME_NOTES);
  const sheet = open && <MemorySheet onClose={() => setOpen(false)} />;

  // The sheet keeps one place in the tree (after the card), so hiding the card never rebuilds it.
  return (
    <>
      {visible && (
        <section className="card memory-card" aria-labelledby="memory-card-h">
          <div className="memory-card__head">
            <span className="memory-card__icon" aria-hidden="true">
              <IconBulb />
            </span>
            <h2 id="memory-card-h" ref={headingRef} tabIndex={-1}>
              What Rewise knows about you
            </h2>
          </div>
          {!memory.enabled ? (
            <p className="small muted">Memory is off. Rewise isn't learning from your sessions.</p>
          ) : newest.length === 0 ? (
            <p className="small muted">
              After a session, Rewise starts noting how you talk and explain, so its help sounds more like you.
            </p>
          ) : (
            <>
              <p className="small muted">{notesCount(memory.notes.length)}, newest first</p>
              <NoteList notes={newest} fallbackFocus={() => headingRef.current} />
            </>
          )}
          <button type="button" className="btn btn--outline" onClick={() => setOpen(true)}>
            {memory.notes.length > HOME_NOTES ? "See all notes" : "Manage memory"}
          </button>
        </section>
      )}
      {sheet}
    </>
  );
}

/**
 * Report: what this session taught Rewise, at the end of the report. Plain text, never announced: a screen reader
 * user meets it in reading order. Hidden for the sample, for old reports with nothing learned, and when memory is off.
 */
export function LearnedCard({ sessionId }: { sessionId: string }) {
  const memory = useMemory();
  const [open, setOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const state = memory.learning[sessionId];
  const fromThis = memory.notes.filter((m) => m.sessionIds.includes(sessionId));
  // The sheet outlives the card: switching memory off or forgetting everything inside it hides the card, not the sheet.
  const sheet = open && <MemorySheet onClose={() => setOpen(false)} />;
  const hidden = !memory.enabled || sessionId.startsWith("sample-") || (!state && fromThis.length === 0);

  const meta = (note: Memory): string =>
    note.sessionIds.length > 1 ? `Seen again, in ${note.sessionIds.length} sessions` : "New";
  let body;
  if (fromThis.length > 0) body = <NoteList notes={fromThis} meta={meta} fallbackFocus={() => headingRef.current} />;
  else if (state === "learning") body = <p className="small muted">Noting what this session shows about you.</p>;
  else if (state === "waiting")
    body = <p className="small muted">Rewise will learn from this session when you're back online.</p>;
  else if (state === "failed")
    body = <p className="small muted">Rewise couldn't learn from this session. It will try again later.</p>;
  else body = <p className="small muted">Nothing new to note this time.</p>;

  return (
    <>
      {!hidden && (
        <section className="card memory-card" aria-labelledby="learned-h">
          <div className="memory-card__head">
            <span className="memory-card__icon" aria-hidden="true">
              <IconBulb />
            </span>
            <h2 id="learned-h" ref={headingRef} tabIndex={-1}>
              What Rewise learned
            </h2>
          </div>
          {body}
          <button type="button" className="btn btn--outline" onClick={() => setOpen(true)}>
            See everything Rewise knows
          </button>
        </section>
      )}
      {sheet}
    </>
  );
}
