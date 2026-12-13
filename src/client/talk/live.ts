/**
 * Talk it through as one live voice conversation (owner, 2026-12-13): Gemini Live hears the student, thinks and
 * answers aloud in one stream, in one voice with an Indian accent, and notices them cutting in itself. Where the
 * server has it set up (config `talk: "live"`) it replaces the classic conversation (conversation.ts), which chained a
 * recogniser, tutor turns and the phone's voices: accents switched between sentences, mixed text was misread, and
 * answers took seconds. Same controller and snapshot, so the sheet is the same.
 *
 * - The server builds the session (report, memory, syllabus, language, the conversation so far) and hands over a
 *   short-lived token locked to it (POST /api/talk/live). The phone streams the microphone and plays the voice.
 * - Turns come from the model's own transcripts: what it heard, and what it said.
 * - A connection lasts about ten minutes: when Google says it is going away, or it drops, a new session starts with
 *   the conversation so far, and what the student says meanwhile is held and sent once it is open.
 * - Listening pauses after TALK_IDLE_PAUSE_MS of quiet, or TALK_MAX_LISTEN_MS in all: the session closes until Resume.
 * - A reply the student cuts off stays on screen whole, marked with how much of it was heard (as before).
 * - Replies can be played again from their own audio, kept for this opening of the sheet.
 * Pure of React; the socket, the player and timers are injected.
 */
import { TALK_IDLE_PAUSE_MS, TALK_MAX_LISTEN_MS, TALK_TURN_MAX_CHARS } from "@shared/config";
import type { LiveTalkResponse } from "@shared/api";
import type { SessionController, TalkListener, TalkListenEvents } from "@shared/controller";
import type { Report } from "@shared/report";
import { LIVE_OPEN_SIGNAL, type Conversation, type TalkTurn } from "@shared/talk";
import type { ConversationController, PausedFor, TalkPhase, TalkSnapshot } from "./conversation";
import type { PcmPlayer } from "./pcm-player";

/** The subset of WebSocket used here. */
export interface LiveSocket {
  binaryType: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number; reason: string }) => void): void;
}

export interface LiveConversationDeps {
  sessionId: string;
  report: Report;
  initial: Conversation | null;
  talk: Pick<SessionController["talk"], "save" | "listen" | "live">;
  player: PcmPlayer;
  connect(url: string): LiveSocket;
  now(): number;
  after(fn: () => void, ms: number): () => void;
  randomId(): string;
  log?(message: string, error?: unknown): void;
}

/** Microphone audio sent at a time: 100 ms (the model wants small chunks, often). */
const SEND_SAMPLES = 1600;
/** Microphone audio held while a session opens (about 8 s), sent once it is. */
const HELD_SAMPLES = 16_000 * 8;
/** Heard words that stop changing this long, with no answer yet, mean Rewise is working out its reply. */
const THINKING_AFTER_MS = 900;
/**
 * The model's transcript of the student can arrive a little after its answer has begun: words heard this soon after
 * the answer started belong to the turn it is answering, not a new one.
 */
const LATE_WORDS_MS = 1500;
/** With no audio going out (muted, typing, the microphone taken), something is sent this often: Google closes a session idle for 120 s. */
const KEEPALIVE_MS = 25_000;
/** Connections tried in a row before the conversation says it could not reach Rewise (Try again). */
const MAX_ATTEMPTS = 3;
/** Replies whose audio is kept to play again (the newest). */
const KEPT_AUDIO = 30;
/** How often the sentence being said is re-checked while Rewise speaks. */
const TICK_MS = 250;
/** A drop not back within this is shown ("Reconnecting"). */
const LOST_AFTER_MS = 2500;

const CANT_CONNECT = "Rewise couldn't connect its voice. Try again.";
const BUSY = "Rewise's voice is busy right now (its free limit). Try again in a minute.";

const clip = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, TALK_TURN_MAX_CHARS);

/** A reply's sentences as shown, cut where a sentence ends. */
export function splitSentences(text: string): string[] {
  return (text.replace(/\s+/g, " ").trim().match(/[^.!?।]+(?:[.!?।]+|$)/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

/** Only sounds or listening noises: never a turn of its own. */
const NOISE = /^(?:[\s.,!?…-]|h+m+|u+m+|a+h+|o+h+|haan|ha|hmm+|achha|acha|ok(?:ay)?)*$/i;

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function pcmFromBase64(data: string): Int16Array {
  const bin = atob(data);
  const out = new Int16Array(bin.length >> 1);
  for (let i = 0; i < out.length; i++) {
    const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    out[i] = v >= 0x8000 ? v - 0x10000 : v;
  }
  return out;
}

function pcmToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    bytes[2 * i] = v & 0xff;
    bytes[2 * i + 1] = (v >> 8) & 0xff;
  }
  return toBase64(bytes);
}

/** The parts of a Live server message used here (https://ai.google.dev/api/live). */
interface ServerMessage {
  setupComplete?: unknown;
  serverContent?: {
    modelTurn?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string }; text?: string }> };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    interrupted?: boolean;
    generationComplete?: boolean;
    turnComplete?: boolean;
  };
  voiceActivity?: { type?: string };
  goAway?: { timeLeft?: string };
}

interface Session {
  socket: LiveSocket;
  ready: boolean;
  /** Google said this connection is ending: a new one starts at the next quiet moment. */
  ending: boolean;
}

export function createLiveConversation(deps: LiveConversationDeps): ConversationController {
  const startedAt = deps.initial?.startedAt ?? deps.now();
  let turns: TalkTurn[] = [...(deps.initial?.turns ?? [])];
  let phase: TalkPhase = "starting";
  let muted = false;
  let micError: string | null = null;
  let pausedFor: PausedFor | null = null;
  let connectionLost = false;
  let error: string | null = null;
  let closed = false;
  let saving: Promise<unknown> = Promise.resolve();

  let listener: TalkListener | null = null;
  let listeningSince = deps.now();
  let session: Session | null = null;
  /** Bumped for each connection: events of an older one are ignored. */
  let generation = 0;
  let attempts = 0;
  let connecting = false;
  let abort: AbortController | null = null;
  let lastSent = deps.now();

  /** Microphone samples waiting to be sent (a part chunk, or all of it while a session opens). */
  let held: Int16Array[] = [];
  let heldSamples = 0;
  /** A typed turn waiting for the session to open. */
  let queuedText: string | null = null;

  /** What the model has heard of the student's current turn. */
  let heard = "";
  /** The student turn the answer being given is for, and when the answer started (late words join it). */
  let answering: { turnId: string | null; since: number } | null = null;
  /** The reply being given: what the model said (its transcript) and its audio. */
  let said = "";
  let audio: Int16Array[] = [];
  /** The model is still producing the reply (no turnComplete or interrupted yet). */
  let generating = false;
  /** The reply has all been produced; it ends once it has all played. */
  let produced = false;
  /** The student cut the reply off here: the rest of what the model produces for it is dropped. */
  let dropping = false;
  let replaying: string | null = null;
  const kept = new Map<string, Int16Array[]>();

  let cancelIdle: (() => void) | null = null;
  let cancelThinking: (() => void) | null = null;
  let cancelTick: (() => void) | null = null;
  let cancelLost: (() => void) | null = null;
  let cancelKeepalive: (() => void) | null = null;

  const listeners = new Set<() => void>();
  const build = (): TalkSnapshot => {
    const { queuedMs, playedMs } = deps.player.progress();
    const sentences = splitSentences(said);
    const share = queuedMs > 0 ? Math.min(1, playedMs / queuedMs) : 0;
    let current = -1;
    if (sentences.length && (phase === "speaking" || generating)) {
      // The sentence being said: as far through the text as the audio is through what has come.
      const at = share * said.length;
      let end = 0;
      current = sentences.length - 1;
      for (let i = 0; i < sentences.length; i++) {
        end += sentences[i]!.length + 1;
        if (at < end) {
          current = i;
          break;
        }
      }
    }
    return {
      phase,
      turns,
      live: heard.trim(),
      reply: !replaying && said.trim() ? { sentences, current } : null,
      replaying,
      muted,
      micError,
      pausedFor,
      error,
      connectionLost,
      replayable: [...kept.keys()],
    };
  };
  let snap = build();
  const emit = () => {
    snap = build();
    for (const l of [...listeners]) l();
  };

  // ------------------------------------------------------------------ turns and saving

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

  function addTurn(turn: Omit<TalkTurn, "id" | "at">): string | null {
    const text = clip(turn.text);
    if (!text) return null;
    const at = Math.max(deps.now(), (turns.at(-1)?.at ?? 0) + 1);
    const id = deps.randomId();
    turns = [...turns, { ...turn, text, id, at }];
    save();
    return id;
  }

  /** What the model heard of the student so far becomes their turn. */
  function commitHeard(): string | null {
    const text = clip(heard);
    heard = "";
    cancelThinking?.();
    cancelThinking = null;
    if (!text || NOISE.test(text)) return null;
    return addTurn({ role: "student", text });
  }

  /** Words heard late, for the turn being answered: added to it. */
  function joinLate(id: string, words: string): void {
    turns = turns.map((t) => (t.id === id ? { ...t, text: clip(`${t.text}${words}`) } : t));
    save();
  }

  /** The reply ends: kept as a turn, whole, marked with how much was heard when the student cut it off. */
  function finishReply(cut: boolean): void {
    const text = clip(said);
    const { queuedMs, playedMs } = deps.player.progress();
    const chunks = audio;
    said = "";
    audio = [];
    produced = false;
    answering = null;
    stopTick();
    if (!text) return;
    const heardOf = cut ? Math.min(text.length, Math.round(text.length * (queuedMs > 0 ? playedMs / queuedMs : 0))) : text.length;
    const id = addTurn({ role: "tutor", text, ...(cut ? { interrupted: true, said: heardOf } : {}) });
    if (id && chunks.length) {
      kept.set(id, chunks);
      while (kept.size > KEPT_AUDIO) kept.delete(kept.keys().next().value!);
    }
  }

  /** Stops Rewise now, keeping what it said as far as it went (talking over it, a typed turn, Interrupt). */
  function cutOff(): void {
    if (replaying) {
      replaying = null;
      deps.player.stop();
      return;
    }
    if (!said && !audio.length) return;
    if (generating) dropping = true;
    finishReply(true);
    deps.player.stop();
  }

  // ------------------------------------------------------------------ timers

  function clearIdle(): void {
    cancelIdle?.();
    cancelIdle = null;
  }

  function toListening(): void {
    clearIdle();
    if (pausedFor) {
      phase = "paused";
      return;
    }
    phase = "listening";
    if (deps.now() - listeningSince >= TALK_MAX_LISTEN_MS) return pause("limit");
    cancelIdle = deps.after(() => {
      cancelIdle = null;
      if (phase === "listening" && !closed) pause("idle");
    }, TALK_IDLE_PAUSE_MS);
    // A connection Google is ending is renewed now, while nobody is talking.
    if (session?.ending) renew();
  }

  function startTick(): void {
    if (cancelTick) return;
    const tick = () => {
      cancelTick = deps.after(tick, TICK_MS);
      emit();
    };
    cancelTick = deps.after(tick, TICK_MS);
  }

  function stopTick(): void {
    cancelTick?.();
    cancelTick = null;
  }

  function keepalive(): void {
    cancelKeepalive?.();
    cancelKeepalive = deps.after(() => {
      cancelKeepalive = null;
      if (closed || !session?.ready) return;
      if (deps.now() - lastSent >= KEEPALIVE_MS) sendAudio(new Int16Array(SEND_SAMPLES));
      keepalive();
    }, KEEPALIVE_MS);
  }

  // ------------------------------------------------------------------ the session

  function sendMessage(message: unknown): void {
    if (!session?.ready) return;
    try {
      session.socket.send(JSON.stringify(message));
      lastSent = deps.now();
    } catch (e) {
      deps.log?.("live send failed", e);
    }
  }

  function sendAudio(samples: Int16Array): void {
    sendMessage({ realtimeInput: { audio: { data: pcmToBase64(samples), mimeType: "audio/pcm;rate=16000" } } });
  }

  function flushHeld(): void {
    if (!session?.ready || heldSamples === 0) return;
    const all = new Int16Array(heldSamples);
    let o = 0;
    for (const h of held) {
      all.set(h, o);
      o += h.length;
    }
    held = [];
    heldSamples = 0;
    for (let i = 0; i < all.length; i += SEND_SAMPLES * 10) sendAudio(all.subarray(i, i + SEND_SAMPLES * 10));
  }

  /** A microphone frame: sent in 100 ms chunks, or held while a session opens. */
  function onAudio(frame: Int16Array): void {
    if (closed || pausedFor) return;
    held.push(frame.slice());
    heldSamples += frame.length;
    if (session?.ready) {
      if (heldSamples >= SEND_SAMPLES) flushHeld();
      return;
    }
    // Waiting for a session: keep the newest seconds only.
    while (heldSamples > HELD_SAMPLES && held.length > 1) heldSamples -= held.shift()!.length;
    if (!session && !connecting && !error) connect();
  }

  function connect(): void {
    if (closed || connecting) return;
    connecting = true;
    const gen = ++generation;
    abort?.abort();
    const a = new AbortController();
    abort = a;
    cancelLost?.();
    cancelLost = deps.after(() => {
      cancelLost = null;
      if (gen === generation && !session?.ready && !closed && !error) {
        connectionLost = true;
        emit();
      }
    }, LOST_AFTER_MS);
    void deps.talk
      .live({ sessionId: deps.sessionId, report: deps.report, turns }, a.signal)
      .then(
        (grant) => {
          if (gen !== generation || closed) return;
          if (!grant) return failed("Live voice is not set up on this server.");
          open(grant, gen);
        },
        (e: unknown) => {
          if (gen !== generation || closed || a.signal.aborted) return;
          deps.log?.("live token failed", e);
          retryOrFail(e instanceof Error && e.message ? e.message : CANT_CONNECT);
        },
      );
  }

  function open(grant: LiveTalkResponse, gen: number): void {
    let socket: LiveSocket;
    try {
      socket = deps.connect(grant.url);
    } catch (e) {
      deps.log?.("live socket failed", e);
      return retryOrFail(CANT_CONNECT);
    }
    const s: Session = { socket, ready: false, ending: false };
    session = s;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      if (gen !== generation) return;
      // The token's locked setup wins; the model is named because the message needs one.
      socket.send(JSON.stringify({ setup: { model: grant.model } }));
    });
    socket.addEventListener("message", (event) => {
      if (gen !== generation) return;
      const text = typeof event.data === "string" ? event.data : event.data instanceof ArrayBuffer ? new TextDecoder().decode(event.data) : null;
      if (text === null) return;
      let message: ServerMessage;
      try {
        message = JSON.parse(text) as ServerMessage;
      } catch {
        return;
      }
      onMessage(message, s);
    });
    socket.addEventListener("close", (event) => {
      if (gen !== generation) return;
      onClose(s, event.code, event.reason);
    });
    socket.addEventListener("error", () => undefined);
  }

  function onReady(s: Session): void {
    s.ready = true;
    connecting = false;
    attempts = 0;
    cancelLost?.();
    cancelLost = null;
    connectionLost = false;
    error = null;
    keepalive();
    flushHeld();
    if (queuedText !== null) {
      const text = queuedText;
      queuedText = null;
      sendMessage({ realtimeInput: { text } });
      phase = "thinking";
    } else if (turns.length === 0) {
      // A new conversation: Rewise opens it.
      sendMessage({ realtimeInput: { text: LIVE_OPEN_SIGNAL } });
      phase = "thinking";
    } else if (phase === "starting") {
      toListening();
    }
    emit();
  }

  function onMessage(m: ServerMessage, s: Session): void {
    if (m.setupComplete !== undefined) onReady(s);
    if (m.goAway) {
      s.ending = true;
      if (phase === "listening" || phase === "paused") renew();
    }
    if (m.voiceActivity?.type === "ACTIVITY_END" && heard.trim() && phase === "hearing") {
      phase = "thinking";
      emit();
    }
    const c = m.serverContent;
    if (!c) return;
    if (c.inputTranscription?.text) onHeard(c.inputTranscription.text);
    if (c.interrupted) {
      // The model noticed the student talking over it: what it said so far stays, marked as cut off.
      generating = false;
      if (dropping) dropping = false;
      else {
        finishReply(true);
        deps.player.stop();
      }
      phase = heard.trim() ? "hearing" : "listening";
      emit();
    }
    for (const part of c.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (data && part.inlineData?.mimeType?.startsWith("audio/")) onVoice(pcmFromBase64(data));
    }
    if (c.outputTranscription?.text && !dropping) {
      startReply();
      said += c.outputTranscription.text;
      emit();
    }
    if (c.turnComplete) {
      generating = false;
      if (dropping) {
        dropping = false;
        return;
      }
      // Heard but not answered (the model chose not to reply): still their turn.
      if (heard.trim() && !said && !audio.length) commitHeard();
      produced = true;
      if (!deps.player.busy()) endReply();
      else emit();
    }
  }

  /** The first sign of a reply: the student's turn it answers is kept, and Rewise is speaking. */
  function startReply(): void {
    if (!generating) {
      generating = true;
      const id = commitHeard();
      let last: string | null = null;
      for (const t of turns) if (t.role === "student") last = t.id;
      answering = { turnId: id ?? last, since: deps.now() };
    }
    if (replaying) {
      replaying = null;
      deps.player.stop();
    }
    clearIdle();
    if (phase !== "speaking") {
      phase = "speaking";
      startTick();
    }
  }

  function onVoice(pcm: Int16Array): void {
    if (dropping || closed) return;
    startReply();
    audio.push(pcm);
    deps.player.push(pcm);
  }

  function onHeard(words: string): void {
    if (closed) return;
    // Their last words, transcribed a moment after the answer began: part of the turn being answered.
    if (answering?.turnId && deps.now() - answering.since < LATE_WORDS_MS && !heard) {
      joinLate(answering.turnId, words);
      emit();
      return;
    }
    // Talking over Rewise while it finishes saying a reply it has already produced: it stops.
    if ((phase === "speaking" && produced) || replaying) cutOff();
    heard += words;
    clearIdle();
    if (phase === "listening" || phase === "paused" || (phase === "speaking" && !generating)) phase = "hearing";
    cancelThinking?.();
    cancelThinking = deps.after(() => {
      cancelThinking = null;
      if (phase === "hearing" && heard.trim() && !closed) {
        phase = "thinking";
        emit();
      }
    }, THINKING_AFTER_MS);
    emit();
  }

  /** The reply has all played. */
  function endReply(): void {
    finishReply(false);
    toListening();
    emit();
  }

  deps.player.onDrain(() => {
    if (closed) return;
    if (replaying) {
      replaying = null;
      stopTick();
      toListening();
      emit();
      return;
    }
    if (produced) endReply();
  });

  function onClose(s: Session, code: number, reason: string): void {
    if (session !== s) return;
    session = null;
    connecting = false;
    cancelKeepalive?.();
    cancelKeepalive = null;
    deps.log?.(`live closed ${code}`, reason);
    if (closed || pausedFor) return;
    // What was being said stays as it went.
    if (said || audio.length) {
      generating = false;
      if (!deps.player.busy()) endReply();
      else produced = true;
    }
    if (/quota|exhausted|rate/i.test(reason)) return failed(BUSY);
    if (code === 1007) return failed(CANT_CONNECT);
    if (s.ending || code === 1000) return connect();
    retryOrFail(CANT_CONNECT);
  }

  /** Google is ending the connection: a new session with the conversation so far, now that nobody is talking. */
  function renew(): void {
    const s = session;
    if (!s) return;
    if (heard.trim()) commitHeard();
    session = null;
    generation++;
    connecting = false;
    try {
      s.socket.close(1000, "renew");
    } catch {
      // Already closed.
    }
    connect();
  }

  function retryOrFail(message: string): void {
    connecting = false;
    attempts++;
    if (attempts >= MAX_ATTEMPTS) return failed(message);
    connectionLost = true;
    emit();
    deps.after(() => {
      if (!closed && !pausedFor && !session && !connecting) connect();
    }, 800 * attempts);
  }

  function failed(message: string): void {
    connecting = false;
    cancelLost?.();
    cancelLost = null;
    connectionLost = false;
    error = message;
    stopTick();
    if (phase === "starting" || phase === "thinking" || phase === "hearing") phase = "listening";
    emit();
  }

  function closeSession(): void {
    const s = session;
    session = null;
    generation++;
    connecting = false;
    abort?.abort();
    cancelKeepalive?.();
    cancelKeepalive = null;
    cancelLost?.();
    cancelLost = null;
    if (s) {
      try {
        s.socket.close(1000, "done");
      } catch {
        // Already closed.
      }
    }
  }

  // ------------------------------------------------------------------ the microphone

  const events: TalkListenEvents = {
    onInterim: () => undefined,
    onSegment: () => undefined,
    onInterrupted() {
      if (closed || pausedFor) return;
      clearIdle();
      pausedFor = "interrupted";
      if (heard.trim() && !generating) commitHeard();
      if (phase === "listening" || phase === "starting" || phase === "hearing") phase = "paused";
      emit();
    },
    onRecovered() {
      if (closed || pausedFor !== "interrupted") return;
      pausedFor = null;
      listeningSince = deps.now();
      if (!session && !connecting) connect();
      if (phase === "paused") toListening();
      emit();
    },
  };

  function listen(prepared: unknown): void {
    if (closed) return;
    const l = deps.talk.listen({ events, prepared, sessionId: deps.sessionId, onAudio });
    listener = l;
    listeningSince = deps.now();
    l.setMuted(muted);
    l.ready.then(
      () => {
        if (closed || listener !== l) return;
        micError = null;
        emit();
      },
      (e: unknown) => {
        void l.stop();
        if (closed || listener !== l) return;
        listener = null;
        micError = e instanceof Error && e.message ? e.message : "The microphone didn't start. You can still type your questions.";
        emit();
      },
    );
  }

  /** Listening pauses: the session and the microphone close until Resume. */
  function pause(why: Exclude<PausedFor, "interrupted">): void {
    clearIdle();
    if (heard.trim()) commitHeard();
    closeSession();
    held = [];
    heldSamples = 0;
    const l = listener;
    listener = null;
    void l?.stop();
    phase = "paused";
    pausedFor = why;
    connectionLost = false;
    emit();
  }

  // ------------------------------------------------------------------ controller

  return {
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },

    start(prepared) {
      if (closed) return;
      listen(prepared);
      connect();
      emit();
    },

    send(text) {
      const t = clip(text);
      if (closed || !t) return;
      cutOff();
      if (heard.trim()) commitHeard();
      addTurn({ role: "student", text: t, typed: true });
      error = null;
      clearIdle();
      if (pausedFor && pausedFor !== "interrupted") {
        // Typing during a pause answers it, without opening the microphone again.
        pausedFor = null;
      }
      if (session?.ready) {
        sendMessage({ realtimeInput: { text: t } });
      } else {
        // The session opens with the conversation so far, this turn included: the model is asked to answer it.
        queuedText = t;
        if (!connecting) connect();
      }
      phase = "thinking";
      emit();
    },

    interrupt() {
      if (closed) return;
      cutOff();
      if (phase === "speaking") toListening();
      emit();
    },

    replay(turnId) {
      if (closed || phase === "thinking" || phase === "starting") return;
      const chunks = kept.get(turnId);
      if (!chunks) return;
      cutOff();
      replaying = turnId;
      for (const c of chunks) deps.player.push(c);
      phase = "speaking";
      clearIdle();
      startTick();
      emit();
    },

    setMuted(next) {
      if (closed || muted === next) return;
      muted = next;
      listener?.setMuted(next);
      if (next) {
        // Nothing more will come from the microphone: the model takes what it has as the end of their turn.
        held = [];
        heldSamples = 0;
        sendMessage({ realtimeInput: { audioStreamEnd: true } });
      } else if (phase === "listening") {
        listeningSince = deps.now();
        toListening();
      }
      emit();
    },

    retry() {
      if (closed) return;
      error = null;
      attempts = 0;
      if (!session && !connecting) connect();
      emit();
    },

    resume(prepare) {
      if (closed || !pausedFor) return;
      pausedFor = null;
      error = null;
      attempts = 0;
      if (!listener) listen(prepare?.() ?? null);
      listeningSince = deps.now();
      if (!session && !connecting) connect();
      if (phase === "paused") toListening();
      emit();
    },

    getLevel: () => (listener && !muted && !pausedFor ? listener.getLevel() : 0),

    async close() {
      if (closed) return;
      // What Rewise was saying stays as far as it went; what the student was saying is their turn.
      if (said || audio.length) finishReply(true);
      if (heard.trim()) commitHeard();
      closed = true;
      deps.player.stop();
      clearIdle();
      stopTick();
      cancelThinking?.();
      closeSession();
      phase = "closed";
      emit();
      const l = listener;
      listener = null;
      await Promise.allSettled([l?.stop(), saving]);
    },
  };
}
