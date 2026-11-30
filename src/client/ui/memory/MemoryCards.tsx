import { useId, useRef } from "react";
import type { Memory } from "@shared/memory";
import { useMemory, useSessionController } from "../../session/context";
import { IconBulb } from "../icons";
import { openHomePage, openHomePageFromScreen } from "../navigation";
import { MemoryList, memoriesCount } from "./MemoryList";

/**
 * Home: one short card, the way in to what Rewise knows (its own page, beside Profile and Settings). Compact on
 * purpose: on a phone "Your sessions" comes after it.
 */
export function MemoryCard({ visible }: { visible: boolean }) {
  const memory = useMemory();
  const n = memory.items.length;
  if (!visible) return null;
  const line = !memory.enabled
    ? "Memory is off. Rewise isn't learning from your sessions."
    : n === 0
      ? "After a session, Rewise starts learning how you talk and the words you use, so its help sounds more like you."
      : `Rewise remembers ${n === 1 ? "1 thing" : `${n} things`} about how you talk, explain and study.`;

  return (
    <section className="card memory-card" aria-labelledby="memory-card-h">
      <div className="memory-card__head">
        <span className="memory-card__icon" aria-hidden="true">
          <IconBulb />
        </span>
        <h2 id="memory-card-h">What Rewise knows about you</h2>
      </div>
      <p className="small muted">{line}</p>
      <button type="button" className="btn btn--outline" data-opens="memory" onClick={() => openHomePage("memory")}>
        {n > 0 ? "See what Rewise knows" : "Memory settings"}
      </button>
    </section>
  );
}

/**
 * Profile and Settings: memory at a glance (on or off, how many) and the way to its page. Back from the page returns
 * here.
 */
export function MemorySummaryCard({ title }: { title: string }) {
  const memory = useMemory();
  const id = useId();
  const n = memory.items.length;
  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      <p className="small muted">
        Rewise remembers how you talk, the words you use, and how you explain and study, so its help sounds more like
        you. You can see, correct or turn this off.
      </p>
      {memory.loaded ? (
        <dl className="summary-list">
          <div>
            <dt>Learn from my sessions</dt>
            <dd>{memory.enabled ? "On" : "Off"}</dd>
          </div>
          <div>
            <dt>Rewise remembers</dt>
            <dd>{n === 0 ? "Nothing yet" : memoriesCount(n)}</dd>
          </div>
        </dl>
      ) : (
        <div className="skel skel--bar" aria-hidden="true" />
      )}
      <div className="row">
        <button
          type="button"
          className="btn btn--outline"
          data-opens="memory"
          onClick={() => openHomePage("memory", { returnHere: true })}
        >
          See what Rewise knows
        </button>
      </div>
    </section>
  );
}

/**
 * Report: what this session taught Rewise, at the end of the report. Plain text, never announced: a screen reader
 * user meets it in reading order. Hidden for the sample, for old reports with nothing learned, and when memory is off.
 */
export function LearnedCard({ sessionId }: { sessionId: string }) {
  const controller = useSessionController();
  const memory = useMemory();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const state = memory.learning[sessionId];
  const fromThis = memory.items.filter((m) => m.sessionIds.includes(sessionId));
  if (!memory.enabled || sessionId.startsWith("sample-") || (!state && fromThis.length === 0)) return null;

  const meta = (m: Memory): string => (m.sessionIds.length > 1 ? `Seen again, in ${m.sessionIds.length} sessions` : "New");
  let body;
  if (fromThis.length > 0) body = <MemoryList items={fromThis} meta={meta} fallbackFocus={() => headingRef.current} />;
  else if (state === "learning") body = <p className="small muted">Working out what this session shows about you.</p>;
  else if (state === "waiting") body = <p className="small muted">Rewise will learn from this session when you're back online.</p>;
  else if (state === "failed") body = <p className="small muted">Rewise couldn't learn from this session. It will try again later.</p>;
  else body = <p className="small muted">Nothing new to remember this time.</p>;

  return (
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
      {/* Leaves the report for the memory page; Back from there goes where Done would have. */}
      <button
        type="button"
        className="btn btn--outline"
        onClick={() => openHomePageFromScreen("memory", () => controller.dispatch({ type: "CLOSE" }))}
      >
        See everything Rewise knows
      </button>
    </section>
  );
}
