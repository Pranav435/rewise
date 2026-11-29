import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import type { RecapVoice } from "@shared/controller";
import { languageName, type LanguageProfile } from "@shared/language";
import {
  browserAudio,
  browserSpeech,
  createNeuralRecapPlayer,
  createRecapPlayer,
  splitParagraphs,
  type AudioPlayerOptions,
  type RecapPlayer,
  type RecapPlayerOptions,
} from "../../audio/recap-player";
import { piperVoices, type NeuralSpeaker, type NeuralVoices, type VoiceDownload } from "../../audio/piper/client";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";
import { IconPause, IconPlay, IconStop } from "../icons";

interface Props {
  text: string;
  /** The session's language mix; helps pick the voice language. */
  language?: LanguageProfile;
  /** Tests inject a fake speechSynthesis (the phone's voice); undefined uses the browser's, null means none. */
  speech?: RecapPlayerOptions | null;
  /** Tests inject a fake audio element (for the neural voice); undefined uses the browser's, null means none. */
  audio?: AudioPlayerOptions | null;
  /** Tests inject fake neural voices; undefined uses Piper when this browser can run it, null means none. */
  neural?: NeuralVoices | null;
  /** Filled with a function that stops speech now (the sheet's Close button calls it). */
  stopRef?: MutableRefObject<(() => void) | null>;
  /** Announced once the recap can be played (or, with no way to play it, read). */
  readyMessage?: string;
}

/** The recap's voice once ready: the speech script, and the neural voice (null: the phone's own voice reads it). */
interface Prepared {
  for: string[][];
  voice: RecapVoice;
  speaker: NeuralSpeaker | null;
}

const VOICE_FAILED = "The voice stopped working, so your phone's voice will read the recap.";

function makePlayer(
  text: string,
  p: Prepared,
  synth: RecapPlayerOptions | null,
  audioOptions: AudioPlayerOptions | null,
  onFail: () => void,
): RecapPlayer | null {
  const spoken = p.voice.paragraphs.flat();
  if (p.speaker && audioOptions) return createNeuralRecapPlayer(text, spoken, p.speaker, audioOptions, onFail);
  if (synth) return createRecapPlayer(text, synth, { lang: p.voice.lang, sentences: spoken });
  return null;
}

/**
 * The finished recap text, with Play / Pause / Stop. First it gets the voice ready: the speech script (written in the
 * voice's own script), then the neural voice (downloaded once, then the first sentence made so Play starts at once).
 * Meanwhile the text shows and Play waits. Nothing here is a live region.
 */
export function RecapView({ text, language, speech, audio, neural, stopRef, readyMessage }: Props) {
  const controller = useSessionController();
  const synth = useMemo(() => (speech === undefined ? browserSpeech() : speech), [speech]);
  const audioOptions = useMemo(() => (audio === undefined ? browserAudio() : audio), [audio]);
  const voices = useMemo(() => (neural === undefined ? piperVoices() : neural), [neural]);
  const paragraphs = useMemo(() => splitParagraphs(text), [text]);
  const canSpeak = (synth !== null || (audioOptions !== null && voices !== null)) && paragraphs.length > 0;
  // Keyed by the paragraphs they were made for, so a new text never shows the old voice.
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [script, setScript] = useState<{ for: string[][]; voice: RecapVoice } | null>(null);
  const [download, setDownload] = useState<({ for: string[][] } & VoiceDownload) | null>(null);
  const ready = prepared?.for === paragraphs ? prepared : null;
  const waiting = !ready && script?.for === paragraphs ? script.voice : null;
  const progress = download?.for === paragraphs && download.loaded < download.total ? download : null;

  /** Sets the voice for this text unless it is already set: the preparation or "Use the phone's voice now", first wins. */
  const settle = (next: Prepared) => setPrepared((prev) => (prev?.for === next.for ? prev : next));

  // Announce once per text, when its voice is settled and Play works (not again when a failed voice hands over).
  const announcedFor = useRef<string[][] | null>(null);
  useEffect(() => {
    if (!ready || !readyMessage || announcedFor.current === ready.for) return;
    announcedFor.current = ready.for;
    announce(readyMessage);
  }, [ready, readyMessage]);

  useEffect(() => {
    if (!canSpeak) {
      if (readyMessage) announce(readyMessage);
      return;
    }
    const ac = new AbortController();
    void (async () => {
      let voice: RecapVoice;
      try {
        voice = await controller.prepareRecapVoice({ paragraphs, ...(language ? { language } : {}) }, ac.signal);
      } catch {
        voice = { lang: "en", paragraphs };
      }
      if (ac.signal.aborted) return;
      let speaker: NeuralSpeaker | null = null;
      if (voices && audioOptions && voices.has(voice.lang)) {
        setScript({ for: paragraphs, voice });
        try {
          const loaded = await voices.load(voice.lang, (p) => {
            if (!ac.signal.aborted) setDownload({ for: paragraphs, ...p });
          });
          const first = voice.paragraphs[0]?.[0];
          if (first) await loaded.speak(first);
          speaker = loaded;
        } catch {
          // No network, full storage, a phone too old to run it: the phone's own voice reads the recap.
        }
        if (ac.signal.aborted) return;
      }
      settle({ for: paragraphs, voice, speaker });
    })();
    return () => ac.abort();
  }, [controller, paragraphs, language, canSpeak, readyMessage, voices, audioOptions]);

  const player = useMemo(() => {
    if (!ready) return null;
    const onFail = () => {
      setPrepared((prev) => (prev === ready ? { ...ready, speaker: null } : prev));
      announce(VOICE_FAILED);
    };
    return makePlayer(text, ready, synth, audioOptions, onFail);
  }, [text, ready, synth, audioOptions]);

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

  if (!canSpeak || (ready && !player)) {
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
  const status = progress
    ? `Downloading the ${languageName(waiting?.lang ?? "en")} voice: ${Math.floor((progress.loaded / progress.total) * 100)}% of ${Math.round(progress.total / 1e6)} MB. It downloads only once.`
    : null;
  const usePhoneVoice =
    waiting && synth
      ? () => settle({ for: paragraphs, voice: waiting, speaker: null })
      : undefined;
  return (
    <Controls paragraphs={paragraphs} player={player} status={status} {...(usePhoneVoice ? { usePhoneVoice } : {})} />
  );
}

const IDLE = { state: "idle", index: -1 } as const;
const noop = () => () => undefined;

/** Play / Pause / Stop and the text with the sentence being read highlighted. With no player yet, Play waits. */
function Controls({
  paragraphs,
  player,
  status,
  usePhoneVoice,
}: {
  paragraphs: string[][];
  player: RecapPlayer | null;
  /** What the wait is for (the voice download), or null for a plain "getting ready". */
  status: string | null;
  /** Offered while the neural voice gets ready: read with the phone's voice now instead. */
  usePhoneVoice?: () => void;
}) {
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
      {!player && <p className="small muted">{status ?? "Getting the voice ready…"}</p>}
      {!player && usePhoneVoice && (
        <button type="button" className="btn btn--quiet" onClick={usePhoneVoice}>
          Use the phone's voice now
        </button>
      )}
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
          <IconPlay />
          {snap.state === "paused" ? "Resume" : "Play"}
        </button>
        <button
          type="button"
          className="btn btn--outline"
          aria-disabled={!playing || undefined}
          onClick={() => player?.pause()}
        >
          <IconPause />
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
          <IconStop />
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
