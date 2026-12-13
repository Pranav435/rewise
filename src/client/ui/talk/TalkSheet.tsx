import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { languageName, likelyRecapLang, type LanguageProfile } from "@shared/language";
import type { Report } from "@shared/report";
import { TALK_TURN_MAX_CHARS } from "@shared/config";
import type { TalkTurn } from "@shared/talk";
import { browserSpeech } from "../../audio/recap-player";
import { piperVoices } from "../../audio/piper/client";
import { prepareAudio } from "../../capture/capture";
import { useSessionController } from "../../session/context";
import { createConversation, type ConversationController, type TalkSnapshot } from "../../talk/conversation";
import { createLiveConversation } from "../../talk/live";
import { createPcmPlayer, type PcmPlayer } from "../../talk/pcm-player";
import { playbackContext, takeTalkPrimer, unlockPhoneVoice } from "../../talk/prime";
import { createTalkTimers, type TalkTimers } from "../../talk/timers";
import { createTutorVoice, type TutorVoice, type VoiceStatus } from "../../talk/voice";
import { topicNamesLine } from "../gaps";
import { IconMic, IconMicOff, IconSpeaker, IconStop } from "../icons";
import { Sheet } from "../Sheet";

interface Props {
  report: Report;
  /** The session's language mix: the voice for it starts downloading as the sheet opens. */
  language?: LanguageProfile;
  onClose: () => void;
  /** Tests inject a voice; undefined makes the real one (Piper on the phone, or the phone's own voice). */
  voice?: TutorVoice;
}

const TITLE = "Talk it through";

/** Status lines (not live regions: anything spoken aloud while the microphone is open can be heard as the student). */
const LINES = {
  starting: "Getting the microphone ready…",
  listening: "Listening. Ask anything about this session.",
  typeOnly: "Type your question below.",
  muted: "Microphone off. Type below, or turn it back on.",
  hearing: "Listening…",
  thinking: "Thinking…",
  // The opening can take a few seconds on a busy model; the student need not wait for it.
  opening: "Rewise is getting ready. You can start talking straight away.",
  speaking: "Rewise is answering. Talk any time to cut in.",
  speakingQuiet: "Rewise is answering.",
  replaying: "Playing it again. Talk any time to cut in.",
  replayingQuiet: "Playing it again.",
  paused: "Paused.",
} as const;

const PAUSED = {
  idle: "Rewise stopped listening after two quiet minutes.",
  limit: "Rewise stopped listening after 30 minutes.",
  interrupted: "Something else has the microphone just now (a call or another app). Rewise listens again as soon as it's free.",
} as const;

const NO_VOICE = "Your browser can't speak, so Rewise's answers appear here to read.";

/** Problems with the connection, shown while they last (plain text: read aloud over the open microphone, they would be heard as the student). */
const OFFLINE = { title: "No internet", detail: "Rewise can't hear or answer you until you're back online." };
/** Offline with listening paused: nothing is being missed, but neither Resume nor a typed message works until then. */
const OFFLINE_PAUSED = { title: "No internet", detail: "Rewise can carry on when you're back online." };
const RECONNECTING = { title: "Reconnecting…", detail: "Keep going: Rewise catches up on what you say when it's back." };

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** The browser's own idea of the network, kept current. */
function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}
const HEADPHONES = "Headphones help: then Rewise hears only you.";

/**
 * What a screen reader may read aloud from this sheet on its own: its title, its controls and the one-word states.
 * Heard back through the open microphone, a turn made only of these is not the student's. Longer lines, and labels
 * made of everyday words ("Try again"), stay out: a short turn made of them ("again", "is it on?") is the student's.
 */
const SCREEN_WORDS: readonly string[] = [
  TITLE,
  "Listening",
  "Thinking",
  "Paused",
  "Interrupt",
  "Mute microphone",
  "Resume listening",
  "Type instead",
  "Send",
  "End conversation",
  "Close",
  "Your conversation",
];

function phaseLine(s: TalkSnapshot): string {
  switch (s.phase) {
    case "starting":
      return LINES.starting;
    case "listening":
      return s.micError ? LINES.typeOnly : s.muted ? LINES.muted : LINES.listening;
    case "hearing":
      return LINES.hearing;
    case "thinking":
      return s.turns.length === 0 && !s.micError && !s.muted ? LINES.opening : LINES.thinking;
    case "speaking":
      if (s.replaying) return s.micError || s.muted || s.pausedFor ? LINES.replayingQuiet : LINES.replaying;
      return s.micError || s.muted || s.pausedFor ? LINES.speakingQuiet : LINES.speaking;
    case "paused":
    case "closed":
      return LINES.paused;
  }
}

function voiceLine(v: VoiceStatus): string | null {
  if (v.kind === "none") return NO_VOICE;
  if (v.kind === "phone" && v.download && v.download.total > 0 && v.download.loaded < v.download.total) {
    const pct = Math.floor((v.download.loaded / v.download.total) * 100);
    return `Getting the ${languageName(v.lang)} voice ready: ${pct}% of ${Math.round(v.download.total / 1e6)} MB, only once. Your phone's voice speaks meanwhile.`;
  }
  return null;
}

/** The running conversation, kept across React StrictMode's remount of the effect (development builds). */
interface Running {
  conversation: ConversationController | null;
  /** The classic conversation's voice; null for the live voice, which speaks for itself. */
  voice: TutorVoice | null;
  /** The live voice's output and its AudioContext. */
  live: { player: PcmPlayer; context: AudioContext } | null;
  /** Timers that keep time while another tab or window is in front. */
  timers: TalkTimers;
  closeTimer: number | null;
  ended: boolean;
}

function useTalk(report: Report, language: LanguageProfile | undefined, injected: TutorVoice | undefined) {
  const controller = useSessionController();
  const ref = useRef<Running | null>(null);
  const [conversation, setConversation] = useState<ConversationController | null>(null);
  const [voice, setVoice] = useState<TutorVoice | null>(null);
  // The live voice (Gemini Live) where the server has it; tests that inject a voice get the classic one.
  const live = !injected && controller.getConfig()?.talk === "live";

  useEffect(() => {
    let running = ref.current;
    if (running && running.closeTimer !== null) {
      // StrictMode unmounted and mounted the effect again: the same conversation goes on.
      window.clearTimeout(running.closeTimer);
      running.closeTimer = null;
    } else if (!running) {
      const primer = takeTalkPrimer();
      const timers = createTalkTimers();
      const context = live ? (primer?.playback ?? playbackContext()) : null;
      if (!context && primer?.playback && primer.playback.state !== "closed") void primer.playback.close().catch(() => undefined);
      if (context) {
        const player = createPcmPlayer(context);
        const r: Running = { conversation: null, voice: null, live: { player, context }, timers, closeTimer: null, ended: false };
        running = r;
        ref.current = r;
        void controller.talk
          .load(report.sessionId)
          .catch(() => null)
          .then((initial) => {
            if (r.ended) {
              primer?.prepared?.dispose();
              return;
            }
            const c = createLiveConversation({
              sessionId: report.sessionId,
              report,
              initial,
              talk: controller.talk,
              player,
              connect: (url) => new WebSocket(url),
              now: () => Date.now(),
              after: (fn, ms) => timers.after(fn, ms),
              randomId: () => crypto.randomUUID(),
              log: (message, error) => console.warn(`[rewise] ${message}`, error ?? ""),
            });
            r.conversation = c;
            setConversation(c);
            c.start(primer?.prepared ?? null);
          });
      } else {
      const v =
        injected ??
        createTutorVoice({
          neural: piperVoices(),
          audio: primer?.audio ?? (typeof Audio === "undefined" ? null : new Audio()),
          phone: browserSpeech(),
          createUrl: (blob) => URL.createObjectURL(blob),
          revokeUrl: (url) => URL.revokeObjectURL(url),
          setTimeout: (fn, ms) => timers.after(fn, ms),
          clearTimeout: (cancel) => (cancel as () => void)(),
        });
      const r: Running = { conversation: null, voice: v, live: null, timers, closeTimer: null, ended: false };
      running = r;
      ref.current = r;
      // Made once per sheet, here, so it outlives StrictMode's remount (unchanged; flagged once the live branch came).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVoice(v);
      // Start the likely voice's download now, while Rewise writes its first line.
      const likely = likelyRecapLang(language);
      if (likely) v.use(likely);
      void controller.talk
        .load(report.sessionId)
        .catch(() => null)
        .then((initial) => {
          if (r.ended) {
            primer?.prepared?.dispose();
            return;
          }
          const c = createConversation({
            sessionId: report.sessionId,
            report,
            initial,
            talk: controller.talk,
            voice: v,
            now: () => Date.now(),
            after: (fn, ms) => timers.after(fn, ms),
            randomId: () => crypto.randomUUID(),
            screenWords: SCREEN_WORDS,
            log: (message, error) => console.warn(`[rewise] ${message}`, error ?? ""),
          });
          r.conversation = c;
          setConversation(c);
          c.start(primer?.prepared ?? null);
        });
      }
    }
    const r = running;
    return () => {
      r.closeTimer = window.setTimeout(() => {
        r.closeTimer = null;
        r.ended = true;
        if (ref.current === r) ref.current = null;
        void (r.conversation ? r.conversation.close() : Promise.resolve()).then(() => {
          if (!injected) r.voice?.dispose();
          if (r.live) {
            r.live.player.dispose();
            if (r.live.context.state !== "closed") void r.live.context.close().catch(() => undefined);
          }
          r.timers.dispose();
          // What they said is learned from once it is all saved (memory on, enough said).
          return controller.talk.learn(report.sessionId);
        });
      }, 0);
    };
  }, [controller, report, language, injected, live]);

  return { conversation, voice, live };
}

const EMPTY: TalkSnapshot = {
  phase: "starting",
  turns: [],
  live: "",
  reply: null,
  replaying: null,
  muted: false,
  micError: null,
  pausedFor: null,
  error: null,
  connectionLost: false,
};
const NO_VOICE_STATUS: VoiceStatus = { kind: "none" };
/** The live voice is always ready: nothing to download. */
const LIVE_VOICE_STATUS: VoiceStatus = { kind: "neural", lang: "en" };
const liveVoiceStatus = () => LIVE_VOICE_STATUS;
const noop = () => () => undefined;

/**
 * A turn as shown. A reply the student cut off shows whole: what was said, where they cut in, and the rest, dimmed,
 * which was written and shown but never said (owner, 2026-12-12: the rest must not disappear).
 */
function TurnText({ turn }: { turn: TalkTurn }) {
  if (!turn.interrupted) return <>{turn.text}</>;
  const at = Math.min(turn.said ?? turn.text.length, turn.text.length);
  const said = turn.text.slice(0, at).trim();
  const rest = turn.text.slice(at).trim();
  return (
    <>
      {said}
      <span className="talk__cut"> ({rest ? "you cut in here" : "you cut in"})</span>
      {rest && <span className="talk__unsaid"> {rest}</span>}
    </>
  );
}

/** The microphone's level as a dot that grows with the student's voice (drawn per frame, never re-rendered). */
function LevelDot({ conversation }: { conversation: ConversationController | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!conversation) return;
    let raf = 0;
    const tick = () => {
      ref.current?.style.setProperty("--level", conversation.getLevel().toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [conversation]);
  return <span ref={ref} className="talk__dot" aria-hidden="true" />;
}

/**
 * Talk it through: a spoken conversation with Rewise about this report. Rewise opens; then the student talks any
 * time (cutting in while Rewise speaks), types, mutes the microphone or interrupts. The conversation is kept with the
 * session on this phone. Nothing here is a live region except errors: Rewise's voice already says the answers, and a
 * screen reader speaking over the open microphone would be heard as the student.
 */
export default function TalkSheet({ report, language, onClose, voice: injected }: Props) {
  const { conversation, voice, live } = useTalk(report, language, injected);
  const s = useSyncExternalStore(
    conversation ? conversation.subscribe : noop,
    conversation ? conversation.getSnapshot : () => EMPTY,
    conversation ? conversation.getSnapshot : () => EMPTY,
  );
  const v = useSyncExternalStore(
    voice ? voice.subscribe : noop,
    voice ? voice.status : live ? liveVoiceStatus : () => NO_VOICE_STATUS,
    voice ? voice.status : live ? liveVoiceStatus : () => NO_VOICE_STATUS,
  );
  const online = useOnline();
  // Nothing once the conversation is closed; offline while paused, worded for a paused conversation.
  const connection =
    s.phase === "closed" ? null : !online ? (s.pausedFor ? OFFLINE_PAUSED : OFFLINE) : s.connectionLost && !s.pausedFor ? RECONNECTING : null;
  const [draft, setDraft] = useState("");
  const inputId = useId();
  const logRef = useRef<HTMLOListElement>(null);

  // Keep the newest words in view, unless the student has scrolled up to read.
  useEffect(() => {
    const body = logRef.current?.closest(".sheet__body");
    if (!body) return;
    if (body.scrollHeight - body.scrollTop - body.clientHeight < 160) body.scrollTop = body.scrollHeight;
  }, [s.turns, s.reply, s.live]);

  const busy = s.phase === "speaking" || s.phase === "thinking";
  // A message is played again by Rewise's voice: with no voice at all there is nothing to play it with.
  const canReplay = v.kind !== "none" && s.phase !== "closed";
  const voiceNote = voiceLine(v);
  const send = (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!draft.trim() || !conversation) return;
    conversation.send(draft);
    setDraft("");
  };
  const resume = () => {
    // Inside the tap: iOS lets the microphone's audio and the phone's voice start only here.
    unlockPhoneVoice();
    conversation?.resume(() => prepareAudio());
  };

  return (
    <Sheet title={TITLE} subtitle={topicNamesLine(report.topics) || report.topics[0]?.title} onClose={onClose}>
      <div className="talk" data-phase={s.phase} data-muted={s.muted || !!s.micError || !!s.pausedFor || undefined}>
        <p className="talk__status">
          <LevelDot conversation={conversation} />
          <span>{phaseLine(s)}</span>
        </p>
        {s.pausedFor && (
          <div className="talk__notice">
            <p>{PAUSED[s.pausedFor]}</p>
            <button type="button" className="btn" onClick={resume}>
              <IconMic />
              Resume listening
            </button>
          </div>
        )}
        {connection && (
          <div className="talk__notice talk__notice--problem" key={connection.title}>
            <p className="talk__notice-title">{connection.title}</p>
            <p>{connection.detail}</p>
          </div>
        )}
        {s.micError && (
          <p className="talk__notice" role="alert">
            {s.micError}
          </p>
        )}
        {voiceNote && <p className="talk__note">{voiceNote}</p>}

        <ol className="talk__log" aria-label="Your conversation" ref={logRef}>
          {s.turns.map((t) => {
            const playing = s.replaying === t.id;
            return (
              <li key={t.id} className={`talk__turn talk__turn--${t.role}`} data-replaying={playing || undefined}>
                <div className="talk__turn-head">
                  <span className="talk__who">{t.role === "student" ? "You" : "Rewise"}</span>
                  {t.role === "tutor" && canReplay && (!s.replayable || s.replayable.includes(t.id)) && (
                    <button
                      type="button"
                      className="talk__replay"
                      aria-label={playing ? "Stop playing" : "Play this message again"}
                      aria-pressed={playing}
                      aria-disabled={s.phase === "thinking" || s.phase === "starting" || undefined}
                      onClick={() => {
                        if (!conversation) return;
                        if (playing) conversation.interrupt();
                        else if (s.phase !== "thinking" && s.phase !== "starting") {
                          // Inside the tap: iOS lets the phone's voice start only here.
                          unlockPhoneVoice();
                          conversation.replay(t.id);
                        }
                      }}
                    >
                      {playing ? <IconStop /> : <IconSpeaker />}
                    </button>
                  )}
                </div>
                <p className="talk__text">
                  <TurnText turn={t} />
                </p>
              </li>
            );
          })}
          {s.reply && s.reply.sentences.length > 0 && (
            <li className="talk__turn talk__turn--tutor" data-live="true">
              <span className="talk__who">Rewise</span>
              <p className="talk__text">
                {s.reply.sentences.map((sentence, i) => (
                  <span key={i} className="recap__s" data-speaking={i === s.reply?.current ? "true" : undefined}>
                    {sentence}{" "}
                  </span>
                ))}
              </p>
            </li>
          )}
          {s.live && (
            <li className="talk__turn talk__turn--student" data-live="true">
              <span className="talk__who">You</span>
              <p className="talk__text">{s.live}</p>
            </li>
          )}
          {s.turns.length === 0 && !s.reply?.sentences.length && !s.live && (
            <li className="talk__empty" aria-hidden="true">
              <span className="skel" />
              <span className="skel skel--w60" />
            </li>
          )}
        </ol>

        {s.error && (
          <div className="talk__notice" role="alert">
            <p>{s.error}</p>
            <button type="button" className="btn" onClick={() => conversation?.retry()}>
              Try again
            </button>
          </div>
        )}

        <div className="talk__controls">
          <button
            type="button"
            className="btn"
            aria-disabled={!busy || undefined}
            onClick={() => {
              if (busy) conversation?.interrupt();
            }}
          >
            <IconStop />
            Interrupt
          </button>
          {!s.micError && (
            <button
              type="button"
              className="btn btn--outline"
              aria-pressed={s.muted}
              onClick={() => conversation?.setMuted(!s.muted)}
            >
              {s.muted ? <IconMicOff /> : <IconMic />}
              Mute microphone
            </button>
          )}
        </div>

        <form className="talk__type" onSubmit={send}>
          <label htmlFor={inputId}>Type instead</label>
          <div className="talk__type-row">
            <input
              id={inputId}
              className="talk__input"
              type="text"
              autoComplete="off"
              enterKeyHint="send"
              aria-describedby={draft.length > TALK_TURN_MAX_CHARS ? `${inputId}-long` : undefined}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="btn" aria-disabled={!draft.trim() || !conversation || undefined}>
              Send
            </button>
          </div>
          {draft.length > TALK_TURN_MAX_CHARS && (
            <p id={`${inputId}-long`} className="small muted">
              That's long: Rewise reads the last {TALK_TURN_MAX_CHARS.toLocaleString("en-IN")} characters, so put your question at the end.
            </p>
          )}
        </form>

        <p className="talk__note">{HEADPHONES}</p>
        <button type="button" className="btn btn--outline btn--block" onClick={onClose}>
          End conversation
        </button>
      </div>
    </Sheet>
  );
}
