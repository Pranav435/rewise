import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { MAX_TOLD_MEMORIES, MEMORY_KIND_LABELS, MEMORY_KIND_ORDER, MEMORY_TEXT_MAX } from "@shared/memory";
import { useAccount } from "../../account/store";
import { useMemory, useSessionController } from "../../session/context";
import { announce } from "../announce";
import { IconBack } from "../icons";
import { closeHomePage } from "../navigation";
import { MemoryList, memoriesCount } from "./MemoryList";
import { knowsHowTheyTalk, mixPercents, mixSentence, sessionsBehind } from "./how-you-speak";

/** Where the notes are kept, in the words the page uses: the account follows the student, the phone does not. */
function useKeptWith(): "account" | "phone" {
  return useAccount()?.mode === "signed-in" ? "account" : "phone";
}

/** The switch that stops Rewise learning and using what it knows. */
function LearningCard() {
  const controller = useSessionController();
  const memory = useMemory();
  const id = useId();

  async function toggle(enabled: boolean) {
    try {
      // No announcement: a switch says its own new state.
      await controller.memory.setEnabled(enabled);
    } catch {
      announce("Rewise couldn't save that. Try again.");
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>Learning</h2>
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
          : "Rewise isn't learning anything new or using what it remembers. It all stays until you forget it."}
      </p>
    </section>
  );
}

/**
 * How Rewise hears the student: their usual language mix, measured from their recent sessions (never a memory, so it
 * has no Forget: deleting a session takes it out), and what Rewise does with it. Shown once there is a mix to show.
 */
function HowYouSpeakCard() {
  const memory = useMemory();
  const id = useId();
  const profile = memory.usualMix?.language;
  if (!memory.enabled || !profile || profile.mix.length === 0) return null;
  const rows = mixPercents(profile);
  const measured = memory.usualMix?.sessions ?? 0;
  const behind = sessionsBehind(memory.items);
  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>How you speak</h2>
      <p>{mixSentence(profile)}</p>
      {rows.length > 1 && (
        // The sentence above says it all; the bar is the same mix at a glance.
        <div className="mix-bar" aria-hidden="true">
          <div className="mix-bar__bar">
            {rows.map((r, i) => (
              <span key={r.lang} className={`mix-bar__part mix-bar__part--${Math.min(i, 2)}`} style={{ flexGrow: r.percent }} />
            ))}
          </div>
          <div className="mix-bar__legend">
            {rows.map((r, i) => (
              <span key={r.lang} className="mix-bar__key">
                <span className={`mix-bar__swatch mix-bar__part--${Math.min(i, 2)}`} />
                {r.name} {r.percent}%
              </span>
            ))}
          </div>
        </div>
      )}
      <p className="small muted">
        Measured from your last {measured === 1 ? "session" : `${measured} sessions`}. Rewise writes your answers, gap
        fixes and recaps in the same mix{knowsHowTheyTalk(memory.items) ? ", in your own words where it can" : ""}.{" "}
        {behind > 0 ? `What it knows about you comes from ${behind === 1 ? "1 session" : `${behind} sessions`}; ` : ""}
        {behind > 0 ? "the" : "The"} more you study out loud, the more its help sounds like you.
      </p>
    </section>
  );
}

/** Everything learned from sessions, grouped by kind, each with Forget. */
function LearnedCard() {
  const memory = useMemory();
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const learned = memory.items.filter((m) => m.source === "learned");
  const groups = MEMORY_KIND_ORDER.filter((kind) => kind !== "told")
    .map((kind) => ({ kind, items: learned.filter((m) => m.kind === kind) }))
    .filter((g) => g.items.length > 0);

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} ref={headingRef} tabIndex={-1}>
        What Rewise has learned
      </h2>
      {!memory.loaded ? (
        <div className="skel skel--bar" aria-hidden="true" />
      ) : learned.length === 0 ? (
        <p className="small muted">
          {memory.enabled
            ? "Nothing yet. After your next session, what Rewise notices about you shows up here."
            : "Nothing yet. Memory is off, so Rewise isn't learning from your sessions."}
        </p>
      ) : (
        <>
          <p className="small muted">{memoriesCount(learned.length)}, from your sessions</p>
          {groups.map((g) => (
            <div key={g.kind} className="memory__group">
              <h3 className="memory__kind">{MEMORY_KIND_LABELS[g.kind]}</h3>
              <MemoryList items={g.items} fallbackFocus={() => headingRef.current} />
            </div>
          ))}
        </>
      )}
    </section>
  );
}

/** The student's own notes, and the field to add one. */
function ToldCard() {
  const controller = useSessionController();
  const memory = useMemory();
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const told = memory.items.filter((m) => m.source === "student");

  async function add(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await controller.memory.add(draft);
      setDraft("");
      setError(null);
      announce("Rewise will remember that.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rewise couldn't add that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} ref={headingRef} tabIndex={-1}>
        {MEMORY_KIND_LABELS.told}
      </h2>
      {told.length > 0 && <MemoryList items={told} fallbackFocus={() => headingRef.current} />}
      <form className="stack-form" onSubmit={(e) => void add(e)} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={`${id}-own`}>
            Tell Rewise something about how you study
          </label>
          <input
            id={`${id}-own`}
            className="field__control"
            type="text"
            autoComplete="off"
            maxLength={MEMORY_TEXT_MAX}
            placeholder="For example: I learn best with diagrams"
            value={draft}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-err` : told.length >= MAX_TOLD_MEMORIES ? `${id}-full` : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              if (error) setError(null);
            }}
          />
          {told.length >= MAX_TOLD_MEMORIES && (
            <p id={`${id}-full`} className="field__hint">
              You've added {MAX_TOLD_MEMORIES} of your own. Forget one to add another.
            </p>
          )}
        </div>
        {error && (
          <p id={`${id}-err`} className="notice notice--error" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="btn" aria-disabled={busy || undefined}>
            Remember this
          </button>
        </div>
      </form>
    </section>
  );
}

/** Forget everything, with a confirmation that lands on the safe choice (as Delete account does). */
function ForgetAllCard({ pageHeadingRef }: { pageHeadingRef: RefObject<HTMLHeadingElement | null> }) {
  const controller = useSessionController();
  const memory = useMemory();
  const kept = useKeptWith();
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // The confirmation replaces the button that opened it: land on "Keep them", and back on the button after.
  useEffect(() => {
    if (confirming) keepRef.current?.focus({ preventScroll: true });
    else if (wasConfirming.current) openRef.current?.focus({ preventScroll: true });
    wasConfirming.current = confirming;
  }, [confirming]);
  const n = memory.items.length;

  async function forgetAll() {
    setBusy(true);
    try {
      await controller.memory.forgetAll();
      // This card goes with the memories: the page heading takes focus.
      wasConfirming.current = false;
      pageHeadingRef.current?.focus({ preventScroll: true });
      announce("Rewise forgot everything it knew about you.");
    } catch {
      setBusy(false);
      announce("Rewise couldn't forget that. Try again.");
    }
  }

  return (
    <section className="card settings-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>Forget everything</h2>
      <p className="small muted">
        Rewise forgets all {memoriesCount(n)}, {kept === "account" ? "here and in your account" : "on this phone"}.
        {memory.enabled ? " It starts learning again from your next session." : ""}
      </p>
      {confirming ? (
        <div className="memory__confirm" role="group" aria-labelledby={`${id}-confirm`}>
          <p id={`${id}-confirm`} className="small">
            <strong>Forget all {memoriesCount(n)}?</strong> This can't be undone.
          </p>
          <div className="row">
            <button type="button" className="btn" ref={keepRef} disabled={busy} onClick={() => setConfirming(false)}>
              Keep them
            </button>
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void forgetAll()}>
              Forget all
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn btn--quiet btn--quiet-danger" ref={openRef} onClick={() => setConfirming(true)}>
            Forget everything
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * "What Rewise knows about you": a page of the account, beside Profile and Settings. What memory is and where it is
 * kept, the switch, everything learned (grouped by kind, each with Forget), the student's own notes with a field to
 * add one, and Forget everything.
 */
export function MemoryPage({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const memory = useMemory();
  const kept = useKeptWith();
  return (
    <div className="ws-main settings-page">
      <div className="subview-head">
        <button type="button" className="btn btn--quiet" onClick={closeHomePage}>
          <IconBack />
          Back
        </button>
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="settings-page__title">
        What Rewise knows about you
      </h1>
      <p className="small muted settings-page__lede">
        Rewise remembers how you talk, the words you use, and how you explain and study, so its fixes, answers and recaps
        sound more like you.{" "}
        {kept === "account"
          ? "It's saved to your account, so it follows you to any phone or computer you sign in on, and is sent only when Rewise writes something for you."
          : "What it remembers stays on this phone and is sent only when Rewise writes something for you."}
      </p>

      <LearningCard />
      <HowYouSpeakCard />
      <LearnedCard />
      <ToldCard />
      {memory.items.length > 0 && <ForgetAllCard pageHeadingRef={headingRef} />}
    </div>
  );
}
