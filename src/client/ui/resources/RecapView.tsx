import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import type { RecapVoice } from "@shared/controller";
import type { LanguageProfile } from "@shared/language";
import {
  browserAudio,
  browserSpeech,
  createAudioRecapPlayer,
  createRecapPlayer,
  splitParagraphs,
  type AudioPlayerOptions,
  type RecapPlayer,
  type RecapPlayerOptions,
} from "../../audio/recap-player";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";

interface Props {
  text: string;
  /** The session's language mix; helps pick the voice language. */
  language?: LanguageProfile;
  /** Tests inject a fake speechSynthesis; undefined uses the browser's, null means none. */
  speech?: RecapPlayerOptions | null;
  /** Tests inject a fake audio element; undefined uses the browser's, null means none. */
  audio?: AudioPlayerOptions | null;
  /** Filled with a function that stops speech now (the sheet's Close button calls it). */
  stopRef?: MutableRefObject<(() => void) | null>;
  /** Announced once the recap can be played (or, with no way to play it, read). */
  readyMessage?: string;
}

function makePlayer(
  text: string,
  voice: RecapVoice,
  synth: RecapPlayerOptions | null,
  audioOptions: AudioPlayerOptions | null,
): RecapPlayer | null {
  const spoken = voice.paragraphs.flat();
  if (voice.audio && audioOptions) return createAudioRecapPlayer(text, spoken, voice.audio, audioOptions);
  if (synth) return createRecapPlayer(text, synth, { lang: voice.lang, sentences: spoken });
  return null;
}

/**
 * The finished recap text, with Play / Pause / Stop. First it gets the voice ready: the speech script (Hindi in
 * Devanagari) and, when the server has a neural voice, its recording; meanwhile the text shows and Play waits.
 * Nothing here is a live region.
 */
export function RecapView({ text, language, speech, audio, stopRef, readyMessage }: Props) {
  const controller = useSessionController();
  const synth = useMemo(() => (speech === undefined ? browserSpeech() : speech), [speech]);
  const audioOptions = useMemo(() => (audio === undefined ? browserAudio() : audio), [audio]);
  const paragraphs = useMemo(() => splitParagraphs(text), [text]);
  const canSpeak = (synth !== null || audioOptions !== null) && paragraphs.length > 0;
  // Keyed by the paragraphs it was prepared for, so a new text never shows the old voice.
  const [prepared, setPrepared] = useState<{ for: string[][]; voice: RecapVoice } | null>(null);
  const voice = prepared?.for === paragraphs ? prepared.voice : null;

  useEffect(() => {
    if (!canSpeak) {
      if (readyMessage) announce(readyMessage);
      return;
    }
    const ac = new AbortController();
    const settle = (v: RecapVoice) => {
      if (ac.signal.aborted) return;
      setPrepared({ for: paragraphs, voice: v });
      if (readyMessage) announce(readyMessage);
    };
    controller
      .prepareRecapVoice({ paragraphs, ...(language ? { language } : {}) }, ac.signal)
      .then(settle, () => settle({ lang: "en", paragraphs, audio: null }));
    return () => ac.abort();
  }, [controller, paragraphs, language, canSpeak, readyMessage]);

  const player = useMemo(
    () => (voice ? makePlayer(text, voice, synth, audioOptions) : null),
    [text, voice, synth, audioOptions],
  );

  // Stop on unmount, Escape, back gesture and page hide. (Close, scrim and drag unmount the sheet.)
  useEffect(() => {
    if (!player) return;
    const stop = () => player.stop();
    if (stopRef) stopRef.current = stop;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") stop();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") stop();
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("popstate", stop);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", onHide);
      if (stopRef) stopRef.current = null;
      player.dispose();
    };
  }, [player, stopRef]);

  if (!canSpeak || (voice && !player)) {
    return (
      <>
        <p className="small muted">
          Your browser can't read this aloud; here's the recap to read.
        </p>
        {paragraphs.map((p, i) => (
          <p key={i} className="answer">
            {p.join(" ")}
          </p>
        ))}
      </>
    );
  }
  return <Controls paragraphs={paragraphs} player={player} />;
}

const IDLE = { state: "idle", index: -1 } as const;
const noop = () => () => undefined;

/** Play / Pause / Stop and the text with the sentence being read highlighted. With no player yet, Play waits. */
function Controls({ paragraphs, player }: { paragraphs: string[][]; player: RecapPlayer | null }) {
  const snap = useSyncExternalStore(
    player ? player.subscribe : noop,
    player ? player.getSnapshot : () => IDLE,
    player ? player.getSnapshot : () => IDLE,
  );
  const playRef = useRef<HTMLButtonElement>(null);
  const playing = snap.state === "playing";
  const none = !player || player.sentences.length === 0;
  // aria-disabled (not disabled) so focus stays put when a button's state flips under the user.
  let n = 0;
  return (
    <>
      {!player && <p className="small muted">Getting the voice ready…</p>}
      <div className="recap__controls">
        <button
          ref={playRef}
          type="button"
          className="btn"
          aria-disabled={playing || none || undefined}
          onClick={() => {
            if (!playing && !none) player.play();
          }}
        >
          {snap.state === "paused" ? "Resume" : "Play"}
        </button>
        <button
          type="button"
          className="btn btn--outline"
          aria-disabled={!playing || undefined}
          onClick={() => player?.pause()}
        >
          Pause
        </button>
        <button
          type="button"
          className="btn btn--outline"
          aria-disabled={snap.state === "idle" || undefined}
          onClick={() => {
            player?.stop();
            playRef.current?.focus();
          }}
        >
          Stop
        </button>
      </div>
      <div className="recap__text">
        {paragraphs.map((p, pi) => (
          <p key={pi} className="answer">
            {p.map((s) => {
              const i = n++;
              return (
                <span
                  key={i}
                  className="recap__s"
                  data-speaking={snap.index === i ? "true" : undefined}
                >
                  {s}{" "}
                </span>
              );
            })}
          </p>
        ))}
      </div>
    </>
  );
}
