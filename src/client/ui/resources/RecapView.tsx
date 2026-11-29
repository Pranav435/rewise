import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import {
  browserSpeech,
  createRecapPlayer,
  splitParagraphs,
  type RecapPlayer,
  type RecapPlayerOptions,
} from "../../audio/recap-player";
import { IconPause, IconPlay, IconStop } from "../icons";

interface Props {
  text: string;
  speech?: RecapPlayerOptions | null;
  /** Filled with a function that stops speech now (the sheet's Close button calls it). */
  stopRef?: MutableRefObject<(() => void) | null>;
}

/** The finished recap text, with Play / Pause / Stop. Nothing here is a live region. */
export function RecapView({ text, speech, stopRef }: Props) {
  const options = useMemo(
    () => (speech === undefined ? browserSpeech() : speech),
    [speech],
  );
  if (!options) {
    return (
      <>
        <p className="small muted">
          Your browser can't read this aloud; here's the recap to read.
        </p>
        {splitParagraphs(text).map((p, i) => (
          <p key={i} className="answer">
            {p.join(" ")}
          </p>
        ))}
      </>
    );
  }
  return <Player text={text} options={options} stopRef={stopRef} />;
}

function Player({
  text,
  options,
  stopRef,
}: {
  text: string;
  options: RecapPlayerOptions;
  stopRef?: Props["stopRef"];
}) {
  const player: RecapPlayer = useMemo(
    () => createRecapPlayer(text, options),
    [text, options],
  );
  const snap = useSyncExternalStore(
    player.subscribe,
    player.getSnapshot,
    player.getSnapshot,
  );
  const playRef = useRef<HTMLButtonElement>(null);
  const paragraphs = useMemo(() => splitParagraphs(text), [text]);

  // Stop on unmount, Escape, back gesture and page hide. (Close, scrim and drag unmount the sheet.)
  useEffect(() => {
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

  const playing = snap.state === "playing";
  const none = player.sentences.length === 0;
  // aria-disabled (not disabled) so focus stays put when a button's state flips under the user.
  let n = 0;
  return (
    <>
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
          onClick={() => player.pause()}
        >
          <IconPause />
          Pause
        </button>
        <button
          type="button"
          className="btn btn--outline"
          aria-disabled={snap.state === "idle" || undefined}
          onClick={() => {
            player.stop();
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
