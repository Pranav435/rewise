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
 * - Rewise asks for its reply a moment after the student stops (prefetchDelay), while it still waits to be sure they
 *   have finished: the reply is written during the wait, said only once it is over, and dropped if they say more.
 * - A reply the student cuts off (talking over it, sending a typed turn, Interrupt) stops at once but stays on screen
 *   whole, marked interrupted with how much of it was said, so Rewise does not repeat itself (owner, 2026-12-12).
 * - With nothing said for TALK_IDLE_PAUSE_MS, or after TALK_MAX_LISTEN_MS, listening pauses (the speech stream costs
 *   credit while open); Resume opens it again. Another tab or window in front changes nothing (owner, 2026-12-12).
 *   When the phone takes the microphone (a call, another app), listening waits until it is back, and Rewise carries
 *   on thinking and speaking meanwhile.
 * - The student can mute the microphone, type instead, or tap Interrupt.
 * The conversation is saved on the phone after every turn.
 */
import { TALK_IDLE_PAUSE_MS, TALK_MAX_LISTEN_MS, TALK_TURN_MAX_CHARS } from "@shared/config";
import type { SessionController, TalkListener, TalkListenEvents } from "@shared/controller";
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { Conversation, TalkSpoken, TalkTurn } from "@shared/talk";
import { languageProfile } from "../../core/language";
import { BACKCHANNEL, EchoGuard, isBargeIn, isFillerOnly, isNoiseOnly, prefetchDelay, talkWords, turnEndDelay } from "../../core/turn-taking";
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
  /** The tutor turn being played again (its speaker button), by id; null when none is. */
  replaying: string | null;
  muted: boolean;
  /** Why the microphone is not listening (blocked, missing), in plain words; typing still works. */
  micError: string | null;
  /** Listening is paused, and why (Resume opens it again). Rewise can still answer a typed turn meanwhile. */
  pausedFor: PausedFor | null;
  /** The last reply failed, in plain words; Try again asks again. */
  error: string | null;
  /** The recogniser's connection dropped a few seconds ago and is not back yet. */
  connectionLost: boolean;
  /**
   * Tutor turns that can be played again, by id. Absent: all of them (the classic conversation reads any turn again);
   * the live voice plays a reply again from its own audio, kept only while the sheet is open.
   */
  replayable?: readonly string[];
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
  /**
   * Plays a tutor turn again, all of it (also what a cut-off reply never got to say). Whatever Rewise was saying stops
   * first, kept as Interrupt keeps it. The replay adds no turn; the student cutting in stops it as it stops a reply.
   * Not while Rewise is working out a reply.
   */
  replay(turnId: string): void;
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
/**
 * Replies asked for early in one turn, at most: a student who stops and starts ("so... the chlorophyll... is...")
 * would otherwise send one at every pause, each a model call on the shared Studio and one of the 30 a minute.
 */
const MAX_PREFETCHES_PER_TURN = 2;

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
/**
 * A turn longer than TALK_TURN_MAX_CHARS keeps its end, from the start of a word: the question comes last (C11,
 * 2026-12-13: a long typed turn kept its start and lost the question at the end).
 */
export function clip(text: string): string {
  const t = text.trim();
  if (t.length <= TALK_TURN_MAX_CHARS) return t;
  const tail = t.slice(-(TALK_TURN_MAX_CHARS - 1));
  const space = tail.search(/\s/);
  return `…${(space >= 0 && space < 40 ? tail.slice(space) : tail).trim()}`;
}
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
  /** The voice's language for it (the tutor stream's voice event), kept with its turn for replays. */
  lang: string | null;
  /** A tutor turn played again (its id): it adds no turn of its own, whole or cut off. */
  replayOf: string | null;
}

/** A tutor turn's sentences as the voice reads them: as spoken, or (turns saved before 2026-12-13) split from its text. */
function sentencesOf(turn: TalkTurn): SpokenSentence[] {
  if (turn.spoken) return turn.spoken.sentences.map((s) => ({ text: s.text, speech: s.speech }));
  const parts = turn.text.match(/[^.!?।]+(?:[.!?।]+|$)/gu) ?? [turn.text];
  return parts.map((p) => p.trim()).filter(Boolean).map((p) => ({ text: p, speech: p }));
}

/** A reply asked for before the student's turn was over: kept only if the turn ends with the same words. */
interface Prefetch {
  /** The student's words it answers. */
  text: string;
  reply: Reply;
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
  let connectionLost = false;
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
  let prefetch: Prefetch | null = null;
  let cancelPrefetch: (() => void) | null = null;
  /** Replies asked for early in the student's current turn. */
  let prefetches = 0;
  let cancelEnd: (() => void) | null = null;
  let cancelIdle: (() => void) | null = null;
  let closed = false;
  let saving: Promise<unknown> = Promise.resolve();
  /** The voice's language for the latest reply: an old turn saved without its own is played again in it. */
  let lastLang: string | null = [...turns].reverse().find((t) => t.spoken)?.spoken?.lang ?? null;

  const listeners = new Set<() => void>();
  const build = (): TalkSnapshot => ({
    phase,
    turns,
    live: join(pending.text, live),
    reply: reply && !reply.replayOf ? { sentences: reply.sentences.map((s) => s.text), current: reply.current } : null,
    replaying: reply?.replayOf ?? null,
    muted,
    micError,
    pausedFor,
    error,
    connectionLost,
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
    // The same words again, with no answer between (sent again after a failed reply): one turn, asked again (C11).
    const last = turns.at(-1);
    if (turn.role === "student" && last?.role === "student" && last.text.toLowerCase() === text.toLowerCase()) return;
    // Strictly increasing times: memory marks how far it has learned by a turn's time.
    const at = Math.max(deps.now(), (turns.at(-1)?.at ?? 0) + 1);
    turns = [...turns, { ...turn, text, id: deps.randomId(), at }];
    save();
  }

  /** How `r` was spoken, within what a stored turn may hold (a turn that fails its schema would not save at all). */
  function spokenOf(r: Reply): { spoken?: TalkSpoken } {
    const lang = (r.lang ?? lastLang)?.slice(0, 16);
    const sentences = r.sentences
      .filter((s) => s.text.trim() && s.speech.trim())
      .slice(0, 80)
      .map((s) => ({ text: s.text.slice(0, TALK_TURN_MAX_CHARS), speech: s.speech.slice(0, TALK_TURN_MAX_CHARS * 2) }));
    return lang && sentences.length ? { spoken: { lang, sentences } } : {};
  }

  // ------------------------------------------------------------------ timers

  function clearEnd(): void {
    cancelEnd?.();
    cancelEnd = null;
    cancelPrefetch?.();
    cancelPrefetch = null;
  }

  /** A reply asked for early is thrown away: the student said more, or something else came first. */
  function dropPrefetch(): void {
    cancelPrefetch?.();
    cancelPrefetch = null;
    const p = prefetch;
    prefetch = null;
    p?.reply.abort.abort();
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
    // The recogniser has finished what it heard: ask for the reply now, to be said once the wait is over.
    if (!live && pending.text && prefetches < MAX_PREFETCHES_PER_TURN && !(prefetch && prefetch.text === clip(pending.text))) {
      cancelPrefetch = deps.after(() => {
        cancelPrefetch = null;
        startPrefetch();
      }, Math.min(prefetchDelay(wait), wait - 1));
    }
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

  /** New words from the student: their turn goes on (a reply asked for early no longer fits it). */
  function hearing(): void {
    if (phase === "listening" || phase === "starting") phase = "hearing";
    clearIdle();
    dropPrefetch();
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

    /**
     * The phone took the microphone (a call, another app) or its audio stalled. Only listening waits: Rewise carries on
     * thinking and speaking, and what the student had said so far is their turn.
     */
    onInterrupted() {
      if (closed || pausedFor) return;
      clearIdle();
      pausedFor = "interrupted";
      if (live) pending = { text: join(pending.text, live), segments: pending.segments };
      live = "";
      // A turn is asked; words over Rewise that were nothing let it carry on; nothing at all waits, paused.
      if (phase === "hearing") endTurn();
      else if (phase === "listening" || phase === "starting") phase = "paused";
      emit();
    },

    onRecovered() {
      if (closed || pausedFor !== "interrupted") return;
      pausedFor = null;
      listeningSince = deps.now();
      if (phase === "paused") afterPause();
      else emit();
    },

    onConnection(state) {
      if (closed || connectionLost === (state === "lost")) return;
      connectionLost = state === "lost";
      emit();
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
    const early = prefetch;
    prefetch = null;
    prefetches = 0;
    if (!makesTurn(text)) {
      early?.reply.abort.abort();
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
    addTurn(studentTurn(text, segments));
    if (early && early.text === text && !early.reply.abort.signal.aborted) return adopt(early.reply);
    early?.reply.abort.abort();
    deps.voice.chime();
    ask();
  }

  /** Whether what the student said is a turn: over Rewise, only real words; while it waits, anything but "umm". */
  const makesTurn = (text: string): boolean => !!text && !(suspended ? isFillerOnly(text) : isNoiseOnly(text));

  function studentTurn(text: string, segments: readonly Segment[]): Omit<TalkTurn, "id" | "at"> {
    const measured = segments.length ? languageProfile(segments) : null;
    return { role: "student", text, ...(measured && measured.words > 0 ? { language: measured } : {}) };
  }

  /**
   * A reply cut off, as it is kept: everything written so far (it is on screen), marked interrupted, with how much of
   * it was said aloud. Null when nothing had been written.
   */
  function cutOffTurn(r: Reply): Omit<TalkTurn, "id" | "at"> | null {
    if (r.replayOf) return null; // a turn played again is already kept
    const texts = r.sentences.map((s) => s.text);
    const text = clip(texts.join(" "));
    if (!text) return null;
    const said = Math.min(text.length, texts.slice(0, r.started).join(" ").length);
    return { role: "tutor", text, interrupted: true, ...(said < text.length ? { said } : {}), ...spokenOf(r) };
  }

  /** Rewise's reply, cut off: kept whole as an interrupted turn (cutOffTurn), and no more of it is written. */
  function keepCutOff(r: Reply): void {
    r.abort.abort();
    const turn = cutOffTurn(r);
    if (turn) addTurn(turn);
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
    if (text && !r.replayOf) addTurn({ role: "tutor", text, ...spokenOf(r) });
    echoUntil = deps.now() + ECHO_TAIL_MS;
    if (closed) return;
    if (pending.text || live) phase = "hearing";
    else toListening();
    emit();
  }

  /**
   * Stops whatever Rewise was saying or about to say. What it had written stays, whole, marked interrupted with how
   * much was said; a reply asked for early is dropped.
   */
  function silence(): void {
    dropPrefetch();
    const r = reply ?? suspended;
    deps.voice.stop();
    reply = null;
    suspended = null;
    if (r && r.sentences.length > 0) keepCutOff(r);
    else r?.abort.abort();
  }

  function newReply(): Reply {
    return {
      sentences: [],
      current: -1,
      done: false,
      abort: new AbortController(),
      base: 0,
      started: 0,
      guard: new EchoGuard(screen),
      lang: null,
      replayOf: null,
    };
  }

  /** Asks Rewise for its next turn (the opening, when there are no turns yet). */
  function ask(): void {
    if (closed) return;
    silence();
    error = null;
    const r = newReply();
    reply = r;
    echoGuard = r.guard;
    phase = "thinking";
    emit();
    stream(r, turns);
  }

  /**
   * Asks for the reply to what the student has said so far, before their turn is over (scheduleEnd): written while
   * Rewise waits to be sure they have finished, and kept only if they have (endTurn). The turns it is asked with are
   * the ones endTurn would keep: a reply they cut off, then their words.
   */
  function startPrefetch(): void {
    const text = clip(pending.text);
    if (closed || phase !== "hearing" || live || !makesTurn(text)) return;
    dropPrefetch();
    const at = deps.now();
    const cut = suspended ? cutOffTurn(suspended) : null;
    const ahead: TalkTurn[] = [
      ...(cut ? [{ ...cut, id: "early-cut", at }] : []),
      { ...studentTurn(text, pending.segments), id: "early", at: at + 1 },
    ];
    const r = newReply();
    prefetch = { text, reply: r };
    prefetches++;
    stream(r, [...turns, ...ahead]);
  }

  /** The reply asked for early becomes Rewise's answer: what it has written so far is said now, the rest as it comes. */
  function adopt(r: Reply): void {
    silence();
    error = null;
    reply = r;
    echoGuard = r.guard;
    phase = "thinking";
    if (r.sentences.length === 0) deps.voice.chime();
    for (const sentence of r.sentences) deps.voice.say(sentence);
    if (r.done && !deps.voice.busy()) finishReply();
    emit();
  }

  /** Reads one tutor turn into `r`: said at once while it is the reply, made ready while it is asked early. */
  function stream(r: Reply, asked: readonly TalkTurn[]): void {
    const mine = () => !closed && (reply === r || suspended === r || prefetch?.reply === r) && !r.abort.signal.aborted;
    void (async () => {
      try {
        for await (const event of deps.talk.turn({ sessionId: deps.sessionId, report: deps.report, turns: asked }, r.abort.signal)) {
          if (!mine()) return;
          if (event.type === "voice") {
            r.lang = event.lang;
            if (reply === r || prefetch?.reply === r) lastLang = event.lang;
            deps.voice.use(event.lang);
          }
          else if (event.type === "sentence") {
            const sentence = { text: event.text, speech: event.speech };
            r.sentences.push(sentence);
            r.guard.add(sentence.text);
            r.guard.add(sentence.speech);
            // A reply the student stopped keeps its sentences quietly, in case it carries on; one asked early gets its
            // first clips made, so it can start the moment their turn is over.
            if (reply === r) deps.voice.say(sentence);
            else if (prefetch?.reply === r && r.sentences.length <= 2) deps.voice.warm(sentence);
            if (reply === r || suspended === r) emit();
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
        if (prefetch?.reply === r) {
          // Asked early and failed: asked again, in full view, when the turn is over.
          prefetch = null;
          return;
        }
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
    // Listening for the languages spoken in this session.
    const l = deps.talk.listen({ events, prepared, sessionId: deps.sessionId });
    listener = l;
    connectionLost = false;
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
   * Listening pauses after a long quiet stretch or the listening limit: the microphone closes (the speech stream costs
   * credit while open). Rewise is waiting for the student by then; anything half heard is kept as their turn.
   */
  function pause(why: Exclude<PausedFor, "interrupted">): void {
    clearEnd();
    clearIdle();
    silence();
    keepUnfinished();
    const l = listener;
    listener = null;
    void l?.stop();
    phase = "paused";
    pausedFor = why;
    connectionLost = false;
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
      prefetches = 0;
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

    replay(id) {
      if (closed || phase === "starting" || phase === "thinking") return;
      const turn = turns.find((t) => t.id === id && t.role === "tutor");
      if (!turn) return;
      // What Rewise was saying stops, kept as Interrupt keeps it; a replay being played ends.
      silence();
      const r = newReply();
      r.replayOf = id;
      r.done = true;
      r.lang = turn.spoken?.lang ?? lastLang;
      r.sentences = sentencesOf(turn);
      for (const sentence of r.sentences) {
        r.guard.add(sentence.text);
        r.guard.add(sentence.speech);
      }
      if (r.sentences.length === 0) return;
      reply = r;
      echoGuard = r.guard;
      // Speaking from the start (not thinking): words heard now are a cut-in, never the student's last turn going on.
      phase = "speaking";
      if (r.lang) deps.voice.use(r.lang);
      for (const sentence of r.sentences) deps.voice.say(sentence);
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
