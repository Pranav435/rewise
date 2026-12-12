/**
 * Talk it through (decision 32): one spoken conversation with Rewise about a report. Pure of React and of the
 * browser; everything it touches is injected (the engine's `talk` API, the voice, timers), so tests drive it whole.
 *
 * Turn-taking, full barge-in (owner's choice, 2026-12-12):
 * - Rewise speaks first, with one line built from the report. Then the student talks whenever they like; their turn
 *   ends when nothing new has been heard for turnEndDelay ms (longer when they stopped on "and" or "matlab").
 * - The microphone stays open while Rewise speaks. What is heard then is checked against what Rewise is saying
 *   (EchoGuard): its own voice coming back is ignored, "haan" and "hmm" are listening noises, and the student's own
 *   words, or a "wait" or "ruko", stop Rewise at once (isBargeIn).
 * - A barge-in that turns out to be nothing (no real words by the end of the turn) was a false alarm: Rewise carries
 *   on from the sentence it was saying. After two false alarms it needs more words before it stops.
 * - Words heard while Rewise is still thinking mean the student had not finished: their turn is taken back, joined to
 *   the rest, and asked again.
 * - What Rewise said before it was cut off is kept, marked interrupted, so it does not repeat itself.
 * - With nothing said for TALK_IDLE_PAUSE_MS, or after TALK_MAX_LISTEN_MS, listening pauses (the speech stream costs
 *   credit while open); Resume opens it again. An interruption (another app, a call) pauses everything until the
 *   microphone recovers.
 * - The student can mute the microphone, type instead, or tap Interrupt.
 * The conversation is saved on the phone after every turn.
 */
import { TALK_IDLE_PAUSE_MS, TALK_MAX_LISTEN_MS, TALK_TURN_MAX_CHARS } from "@shared/config";
import type { SessionController, TalkListener, TalkListenEvents } from "@shared/controller";
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { Conversation, TalkTurn } from "@shared/talk";
import { languageProfile } from "../../core/language";
import { BACKCHANNEL, EchoGuard, isBargeIn, isFillerOnly, isNoiseOnly, talkWords, turnEndDelay } from "../../core/turn-taking";
import type { SpokenSentence, TutorVoice } from "./voice";

export type TalkPhase =
  /** Opening: the microphone is starting. */
  | "starting"
  /** Waiting for the student (Rewise is silent). */
  | "listening"
  /** The student is talking. */
  | "hearing"
  /** Rewise is working out its reply. */
  | "thinking"
  /** Rewise is speaking. */
  | "speaking"
  /** Listening is paused (see pausedFor). */
  | "paused"
  | "closed";

export type PausedFor = "idle" | "limit" | "interrupted";

export interface TalkSnapshot {
  phase: TalkPhase;
  turns: readonly TalkTurn[];
  /** What the student is saying now, heard but not yet their turn. */
  live: string;
  /** Rewise's reply while it is being said: its sentences so far, and the one being read (-1: none yet). */
  reply: { sentences: readonly string[]; current: number } | null;
  muted: boolean;
  /** Why the microphone is not listening (blocked, missing), in plain words; typing still works. */
  micError: string | null;
  /** Listening is paused, and why (Resume opens it again). Rewise can still answer a typed turn meanwhile. */
  pausedFor: PausedFor | null;
  /** The last reply failed, in plain words; Try again asks again. */
  error: string | null;
}

export interface ConversationDeps {
  sessionId: string;
  report: Report;
  /** The saved conversation, to carry on from; null for a new one. */
  initial: Conversation | null;
  talk: Pick<SessionController["talk"], "turn" | "save" | "listen">;
  voice: TutorVoice;
  now(): number;
  /** One-shot timer; returns a canceller. */
  after(fn: () => void, ms: number): () => void;
  randomId(): string;
  /** Words on screen a screen reader may read aloud: heard back, they are never the student's. */
  screenWords?: readonly string[];
  log?(message: string, error?: unknown): void;
}

export interface ConversationController {
  getSnapshot(): TalkSnapshot;
  subscribe(listener: () => void): () => void;
  /** Opens the microphone (with audio prepared inside the opening tap) and, for a new conversation, Rewise speaks. */
  start(prepared?: unknown): void;
  /** A typed turn: sent at once, cutting Rewise off if it is speaking. */
  send(text: string): void;
  /** Stops Rewise now (the Interrupt button). */
  interrupt(): void;
  setMuted(muted: boolean): void;
  /** Asks again after a failed reply. */
  retry(): void;
  /**
   * Opens listening again after a pause; call inside a tap. `prepare` makes the microphone's audio inside the tap,
   * called only when the microphone has to be opened again.
   */
  resume(prepare?: () => unknown): void;
  /** Microphone level 0..1, for the live ring. */
  getLevel(): number;
  /** Ends it: stops the voice and the microphone and saves. Resolves once saved. */
  close(): Promise<void>;
}

/** After Rewise stops speaking, the recogniser may still hand back its last words for this long. */
export const ECHO_TAIL_MS = 2500;
/** An interim that stops changing this long without becoming final is taken as the end of what they said. */
export const STUCK_INTERIM_MS = 4000;
/** Words that make speech heard while Rewise thinks a continuation of the student's turn, not noise. */
const CONTINUATION_WORDS = 2;
/** False alarms after which cutting in needs more words. */
const FALSE_ALARMS_BEFORE_STRICT = 2;

/** What a screen reader adds when it reads controls aloud: heard on their own, never the student's words. */
const SCREEN_READER_WORDS = [
  "button",
  "heading",
  "dimmed",
  "selected",
  "toggle",
  "dialog",
  "link",
  "text field",
  "edit text",
  "double tap to activate",
  "pressed",
  "not pressed",
  "level",
  "list",
  "end of",
];

const meaningful = (text: string): number => talkWords(text).filter((w) => !BACKCHANNEL.has(w)).length;
const clip = (text: string): string => text.slice(0, TALK_TURN_MAX_CHARS).trim();
const join = (a: string, b: string): string => (a && b ? `${a} ${b}` : a || b);
const EMPTY_PENDING = { text: "", segments: [] as Segment[] };

interface Reply {
  sentences: SpokenSentence[];
  /** Sentence being read (-1: none yet). */
  current: number;
  /** The model has finished writing it. */
  done: boolean;
  abort: AbortController;
  /** The voice counts from 0 after every stop: which of this reply's sentences its 0 is. */
  base: number;
  /** How many of its sentences the voice has started (they count as said). */
  started: number;
  /** What it says and the screen's words: heard back, they are echo. */
  guard: EchoGuard;
}

export function createConversation(deps: ConversationDeps): ConversationController {
  const screen = [...(deps.screenWords ?? []), ...SCREEN_READER_WORDS];
  const screenGuard = new EchoGuard(screen);
  const startedAt = deps.initial?.startedAt ?? deps.now();
  let turns: TalkTurn[] = [...(deps.initial?.turns ?? [])];
  let phase: TalkPhase = "starting";
  let live = "";
  let muted = false;
  let micError: string | null = null;
  let pausedFor: PausedFor | null = null;
  let error: string | null = null;

  let listener: TalkListener | null = null;
  let listeningSince = 0;
  /** The student's words heard so far in their current turn (finished stretches only). */
  let pending: { text: string; segments: Segment[] } = EMPTY_PENDING;
  let reply: Reply | null = null;
  /** A reply stopped by a barge-in, kept until the turn shows whether the student really said something. */
  let suspended: Reply | null = null;
  /** Until when heard words are checked against Rewise's last reply. */
  let echoUntil = 0;
  let echoGuard: EchoGuard | null = null;
  let falseAlarms = 0;
  let cancelEnd: (() => void) | null = null;
  let cancelIdle: (() => void) | null = null;
  let closed = false;
  let saving: Promise<unknown> = Promise.resolve();

  const listeners = new Set<() => void>();
  const build = (): TalkSnapshot => ({
    phase,
    turns,
    live: join(pending.text, live),
    reply: reply ? { sentences: reply.sentences.map((s) => s.text), current: reply.current } : null,
    muted,
    micError,
    pausedFor,
    error,
  });
  let snap: TalkSnapshot = build();
  const emit = () => {
    snap = build();
    for (const l of [...listeners]) l();
  };

  // ------------------------------------------------------------------ saving

  function save(): void {
    const conversation: Conversation = {
      sessionId: deps.sessionId,
      owner: deps.initial?.owner ?? "device", // the engine stamps the real owner when it saves
      turns,
      startedAt,
      updatedAt: deps.now(),
      ...(deps.initial?.learnedUntil ? { learnedUntil: deps.initial.learnedUntil } : {}),
    };
    saving = saving.then(() => deps.talk.save(conversation)).catch((e: unknown) => deps.log?.("could not save the conversation", e));
  }

  function addTurn(turn: Omit<TalkTurn, "id" | "at">): void {
    const text = clip(turn.text);
    if (!text) return;
    // Strictly increasing times: memory marks how far it has learned by a turn's time.
    const at = Math.max(deps.now(), (turns.at(-1)?.at ?? 0) + 1);
    turns = [...turns, { ...turn, text, id: deps.randomId(), at }];
    save();
  }

  // ------------------------------------------------------------------ timers

  function clearEnd(): void {
    cancelEnd?.();
    cancelEnd = null;
  }

  function clearIdle(): void {
    cancelIdle?.();
    cancelIdle = null;
  }

  /** Back to waiting for the student: listening pauses after a long silence, or once it has run too long. */
  function toListening(): void {
    clearIdle();
    if (pausedFor) {
      phase = "paused";
      return;
    }
    phase = "listening";
    if (!listener) return;
    if (deps.now() - listeningSince >= TALK_MAX_LISTEN_MS) return pause("limit");
    cancelIdle = deps.after(() => {
      cancelIdle = null;
      if (phase === "listening" && listener) pause("idle");
    }, TALK_IDLE_PAUSE_MS);
  }

  /**
   * The student's turn ends after a quiet stretch; while the recogniser still holds words, a longer one. With nothing
   * kept at all (a barge-in whose words faded, or were Rewise's own), the turn still ends, so a stopped reply can carry
   * on and the screen goes back to listening.
   */
  function scheduleEnd(): void {
    clearEnd();
    if (!pending.text && !live && !suspended && phase !== "hearing") return;
    const wait = live ? STUCK_INTERIM_MS : turnEndDelay(pending.text);
    cancelEnd = deps.after(() => {
      cancelEnd = null;
      if (live) pending = { text: join(pending.text, live), segments: pending.segments };
      live = "";
      endTurn();
    }, wait);
  }

  // ------------------------------------------------------------------ what was heard

  const echoing = (): boolean => phase === "speaking" || deps.now() < echoUntil;

  /**
   * The student's words in `text`: Rewise's own words taken out while they may still come back, and nothing at all
   * when it is only the screen's labels read aloud.
   */
  function heard(text: string): string {
    const kept = echoing() && echoGuard ? echoGuard.strip(text) : text;
    const words = talkWords(kept);
    if (words.length === 0) return "";
    const screenOnly = words.every((w) => screenGuard.isEcho(w) || BACKCHANNEL.has(w)) && words.some((w) => screenGuard.isEcho(w));
    return screenOnly ? "" : kept.trim();
  }

  /** True when `text`, heard while Rewise speaks, is the student cutting in (otherwise it is ignored). */
  function cutsIn(text: string): boolean {
    if (!reply) return false;
    return isBargeIn(text, reply.guard, falseAlarms >= FALSE_ALARMS_BEFORE_STRICT ? 4 : 2);
  }

  /** Speech heard while Rewise speaks or thinks: true when it is the student's and should be taken in. */
  function admit(text: string): boolean {
    if (phase === "speaking") {
      if (!cutsIn(text)) return false;
      bargeIn();
    } else if (phase === "thinking") {
      if (meaningful(heard(text)) < CONTINUATION_WORDS) return false;
      takeBack();
    }
    return true;
  }

  function hearing(): void {
    if (phase === "listening" || phase === "starting") phase = "hearing";
    clearIdle();
  }

  const events: TalkListenEvents = {
    onInterim(text) {
      if (closed || pausedFor) return;
      if (!text.trim()) {
        if (live) {
          live = "";
          scheduleEnd();
          emit();
        }
        return;
      }
      if (!admit(text)) return;
      const now = heard(text);
      if (!now) return;
      live = now;
      hearing();
      scheduleEnd();
      emit();
    },

    onSegment(segment) {
      if (closed || pausedFor) return;
      if (!admit(segment.text)) return;
      const text = heard(segment.text);
      const hadLive = live !== "";
      live = "";
      if (text) {
        pending = { text: join(pending.text, text), segments: [...pending.segments, { ...segment, text }] };
        hearing();
        scheduleEnd();
      } else if (hadLive || suspended || !cancelEnd) {
        // Nothing of the student's in it: the turn's end is not put off (screen labels read aloud, an echo), only
        // made sure of.
        scheduleEnd();
      }
      emit();
    },

    onInterrupted() {
      if (closed || pausedFor) return;
      pause("interrupted");
    },

    onRecovered() {
      if (closed || pausedFor !== "interrupted") return;
      pausedFor = null;
      listeningSince = deps.now();
      if (phase === "paused") afterPause();
      else emit();
    },
  };

  // ------------------------------------------------------------------ turns

  /**
   * The student's turn is over. While Rewise was stopped by it, only real words make it a turn ("haan" said over
   * Rewise means "go on", and it carries on). Otherwise Rewise was waiting, so an affirmation is an answer ("haan" to
   * "shall we start with chlorophyll?"); only hesitation ("umm") is not.
   */
  function endTurn(): void {
    clearEnd();
    const text = clip(pending.text);
    const segments = pending.segments;
    pending = EMPTY_PENDING;
    live = "";
    if (!text || (suspended ? isFillerOnly(text) : isNoiseOnly(text))) {
      if (suspended) carryOn();
      else if (phase === "hearing") toListening();
      emit();
      return;
    }
    if (suspended) {
      keepCutOff(suspended);
      suspended = null;
      falseAlarms = 0; // a real cut-in: back to the usual two words
    }
    const measured = segments.length ? languageProfile(segments) : null;
    addTurn({ role: "student", text, ...(measured && measured.words > 0 ? { language: measured } : {}) });
    deps.voice.chime();
    ask();
  }

  /** Rewise's reply as far as it was said, kept as an interrupted turn; the rest is dropped. */
  function keepCutOff(r: Reply): void {
    r.abort.abort();
    const said = r.sentences.slice(0, r.started).map((s) => s.text);
    if (said.length) addTurn({ role: "tutor", text: said.join(" "), interrupted: true });
  }

  /** A false alarm: Rewise goes on from the sentence it was saying when it stopped. */
  function carryOn(): void {
    const r = suspended;
    suspended = null;
    if (!r) return;
    falseAlarms++;
    reply = r;
    const from = Math.max(0, r.started - 1);
    r.base = from;
    r.started = from;
    r.current = -1;
    const rest = r.sentences.slice(from);
    if (rest.length === 0 && r.done) return finishReply();
    phase = rest.length ? "speaking" : "thinking";
    for (const s of rest) deps.voice.say(s);
  }

  /** The student cut in: Rewise stops now, but keeps its reply until the turn shows it was real. */
  function bargeIn(): void {
    if (!reply) return;
    deps.voice.stop();
    suspended = reply;
    reply = null;
    echoUntil = deps.now() + ECHO_TAIL_MS;
    phase = "hearing";
  }

  /** Words heard while Rewise thinks: the student had not finished. Their turn comes back, to be joined to the rest. */
  function takeBack(): void {
    const r = reply;
    reply = null;
    r?.abort.abort();
    deps.voice.stop();
    const last = turns.at(-1);
    if (last?.role === "student" && !last.typed) {
      turns = turns.slice(0, -1);
      save();
      pending = { text: join(last.text, pending.text), segments: pending.segments };
    }
    phase = "hearing";
  }

  function finishReply(): void {
    const r = reply;
    if (!r) return;
    reply = null;
    const text = r.sentences.map((s) => s.text).join(" ");
    if (text) addTurn({ role: "tutor", text });
    echoUntil = deps.now() + ECHO_TAIL_MS;
    if (closed) return;
    if (pending.text || live) phase = "hearing";
    else toListening();
    emit();
  }

  /** Stops whatever Rewise was saying or about to say; what it said stays, marked interrupted. */
  function silence(): void {
    const r = reply ?? suspended;
    deps.voice.stop();
    reply = null;
    suspended = null;
    if (r && r.started > 0) keepCutOff(r);
    else r?.abort.abort();
  }

  /** Asks Rewise for its next turn (the opening, when there are no turns yet). */
  function ask(): void {
    if (closed) return;
    silence();
    error = null;
    const r: Reply = {
      sentences: [],
      current: -1,
      done: false,
      abort: new AbortController(),
      base: 0,
      started: 0,
      guard: new EchoGuard(screen),
    };
    reply = r;
    echoGuard = r.guard;
    phase = "thinking";
    emit();
    const mine = () => !closed && (reply === r || suspended === r) && !r.abort.signal.aborted;
    void (async () => {
      try {
        for await (const event of deps.talk.turn({ sessionId: deps.sessionId, report: deps.report, turns }, r.abort.signal)) {
          if (!mine()) return;
          if (event.type === "voice") deps.voice.use(event.lang);
          else if (event.type === "sentence") {
            const sentence = { text: event.text, speech: event.speech };
            r.sentences.push(sentence);
            r.guard.add(sentence.text);
            r.guard.add(sentence.speech);
            // A reply the student stopped keeps its sentences quietly, in case it carries on.
            if (reply === r) deps.voice.say(sentence);
            emit();
          } else if (event.type === "error") throw new Error(event.error.message);
          else break;
        }
        if (!mine()) return;
        r.done = true;
        if (reply === r && !deps.voice.busy()) finishReply();
      } catch (e) {
        if (!mine()) return;
        r.done = true;
        deps.log?.("tutor turn failed", e);
        if (r.sentences.length > 0) {
          // It broke off after saying something: what was said stands.
          if (reply === r && !deps.voice.busy()) finishReply();
          return;
        }
        if (reply === r) reply = null;
        if (suspended === r) suspended = null;
        error = e instanceof Error && e.message ? e.message : "Rewise couldn't answer just now. Try again.";
        if (phase === "thinking") {
          if (pending.text) phase = "hearing";
          else toListening();
        }
        emit();
      }
    })();
  }

  // ------------------------------------------------------------------ the voice

  const unbindVoice = deps.voice.bind({
    onStart(index) {
      const r = reply;
      if (!r || closed) return;
      r.current = r.base + index;
      r.started = Math.max(r.started, r.current + 1);
      if (phase === "thinking") phase = "speaking";
      emit();
    },
    onDrain() {
      const r = reply;
      if (r && !closed && r.done) finishReply();
    },
  });

  // ------------------------------------------------------------------ listening

  function open(prepared: unknown): void {
    if (closed) return;
    const l = deps.talk.listen({ events, prepared });
    listener = l;
    listeningSince = deps.now();
    l.setMuted(muted);
    l.ready.then(
      () => {
        if (closed || listener !== l) return;
        micError = null;
        if (phase === "starting") toListening();
        emit();
      },
      (e: unknown) => {
        // The speech stream and the wake lock were started with it: let them go too.
        void l.stop();
        if (closed || listener !== l) return;
        listener = null;
        micError = e instanceof Error && e.message ? e.message : "The microphone didn't start. You can still type your questions.";
        if (phase === "starting") phase = "listening";
        emit();
      },
    );
  }

  /**
   * Listening pauses. Rewise stops, keeping what it said; half-heard words are dropped (the student was not there to
   * finish them, or said nothing for minutes). An interruption keeps the microphone, which recovers on its own.
   */
  function pause(why: PausedFor): void {
    clearEnd();
    clearIdle();
    silence();
    keepUnfinished();
    if (why !== "interrupted") {
      const l = listener;
      listener = null;
      void l?.stop();
    }
    phase = "paused";
    pausedFor = why;
    emit();
  }

  /**
   * Back from a pause: a question left unanswered (Rewise was cut off while thinking) is asked again, and an opening
   * that never came is made.
   */
  function afterPause(): void {
    phase = "listening";
    const last = turns.at(-1);
    if (!last || last.role === "student") ask();
    else toListening();
    emit();
  }

  /**
   * What the student had said but not yet finished, kept as their turn when the conversation pauses or closes: it may
   * be a question they had already asked and were adding to (takeBack), which must not vanish. It is answered when
   * listening resumes, or when the conversation is opened again.
   */
  function keepUnfinished(): void {
    const text = clip(join(pending.text, live));
    const segments = pending.segments;
    pending = EMPTY_PENDING;
    live = "";
    if (!text || isNoiseOnly(text)) return;
    const measured = segments.length ? languageProfile(segments) : null;
    addTurn({ role: "student", text, ...(measured && measured.words > 0 ? { language: measured } : {}) });
  }

  // ------------------------------------------------------------------ controller

  return {
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },

    start(prepared) {
      if (closed || phase !== "starting") return;
      open(prepared);
      const last = turns.at(-1);
      // A new conversation opens with Rewise; one left on the student's unanswered turn is answered now.
      if (!last || last.role === "student") ask();
      else emit();
    },

    send(input) {
      const text = clip(input.replace(/\s+/g, " "));
      if (closed || !text) return;
      clearEnd();
      silence();
      // Whatever was half heard goes: they typed what they meant. Listening stays as it was (paused or not).
      pending = EMPTY_PENDING;
      live = "";
      addTurn({ role: "student", text, typed: true });
      ask();
    },

    interrupt() {
      if (closed || (!reply && !suspended)) return;
      silence();
      echoUntil = deps.now() + ECHO_TAIL_MS;
      if (pending.text) phase = "hearing";
      else toListening();
      emit();
    },

    setMuted(next) {
      if (closed || muted === next) return;
      muted = next;
      if (next) {
        // What they had said so far is their turn: taken before the microphone is told, which clears what it held.
        if (live) pending = { text: join(pending.text, live), segments: pending.segments };
        live = "";
        listener?.setMuted(true);
        if (pending.text) endTurn();
      } else {
        listener?.setMuted(false);
      }
      if (!next && phase === "listening") {
        listeningSince = deps.now();
        toListening();
      }
      emit();
    },

    retry() {
      if (closed || reply) return;
      const last = turns.at(-1);
      if (last && last.role !== "student") return;
      ask();
    },

    resume(prepare) {
      if (closed || !pausedFor) return;
      pausedFor = null;
      if (!listener) open(prepare?.() ?? null);
      listeningSince = deps.now();
      // Rewise may be answering a turn typed during the pause: it carries on.
      if (phase === "paused") afterPause();
      else emit();
    },

    getLevel: () => (listener && !muted && !pausedFor ? listener.getLevel() : 0),

    async close() {
      if (closed) return;
      // A reply being said is kept as far as it went; one not started yet is dropped (its question stays, unanswered,
      // and is answered when the conversation is opened again). Unfinished words are kept as the student's turn.
      silence();
      keepUnfinished();
      closed = true;
      clearEnd();
      clearIdle();
      phase = "closed";
      emit();
      unbindVoice();
      const l = listener;
      listener = null;
      await Promise.allSettled([l?.stop(), saving]);
    },
  };
}
