import { useRef, useState } from "react";
import type { Memory } from "@shared/memory";
import { useMemory } from "../../session/context";
import { IconBulb } from "../icons";
import { MemoryList } from "./MemoryList";
import { MemorySheet } from "./MemorySheet";

/**
 * Home: one short card, the way in to what Rewise knows. Compact on purpose: on a phone "Your sessions" comes after it.
 * `visible` hides only the card: an open sheet stays open whatever happens inside it (Forget everything can take away
 * the reason the card was shown).
 */
export function MemoryCard({ visible }: { visible: boolean }) {
  const memory = useMemory();
  const [open, setOpen] = useState(false);
  const n = memory.items.length;
  const line = !memory.enabled
    ? "Memory is off. Rewise isn't learning from your sessions."
    : n === 0
      ? "After a session, Rewise starts remembering how you talk and explain, so its help sounds more like you."
      : `Rewise remembers ${n === 1 ? "1 thing" : `${n} things`} about how you talk, explain and study.`;

  // The sheet keeps one place in the tree (after the card), so hiding the card never rebuilds it.
  return (
    <>
      {visible && (
        <section className="card memory-card" aria-labelledby="memory-card-h">
          <div className="memory-card__head">
            <span className="memory-card__icon" aria-hidden="true">
              <IconBulb />
            </span>
            <h2 id="memory-card-h">What Rewise knows about you</h2>
          </div>
          <p className="small muted">{line}</p>
          <button type="button" className="btn btn--outline" onClick={() => setOpen(true)}>
            {n > 0 ? "See what Rewise knows" : "Memory settings"}
          </button>
        </section>
      )}
      {open && <MemorySheet onClose={() => setOpen(false)} />}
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
  const fromThis = memory.items.filter((m) => m.sessionIds.includes(sessionId));
  const hidden = !memory.enabled || sessionId.startsWith("sample-") || (!state && fromThis.length === 0);

  const meta = (m: Memory): string => (m.sessionIds.length > 1 ? `Seen again, in ${m.sessionIds.length} sessions` : "New");
  let body;
  if (fromThis.length > 0) body = <MemoryList items={fromThis} meta={meta} fallbackFocus={() => headingRef.current} />;
  else if (state === "learning") body = <p className="small muted">Working out what this session shows about you.</p>;
  else if (state === "waiting") body = <p className="small muted">Rewise will learn from this session when you're back online.</p>;
  else if (state === "failed") body = <p className="small muted">Rewise couldn't learn from this session. It will try again later.</p>;
  else body = <p className="small muted">Nothing new to remember this time.</p>;

  // The sheet outlives the card: switching memory off or forgetting everything inside it hides the card, not the sheet.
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
      {open && <MemorySheet onClose={() => setOpen(false)} />}
    </>
  );
}
