import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  browserSpeech,
  createRecapPlayer,
  splitParagraphs,
  type RecapPlayer,
  type RecapPlayerOptions,
} from "../../audio/recap-player";

/** The finished recap text, with Play / Pause / Stop. Nothing here is a live region. */
export function RecapView({
  text,
  speech,
}: {
  text: string;
  speech?: RecapPlayerOptions | null;
}) {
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
  return <Player text={text} options={options} />;
}

function Player({
  text,
  options,
}: {
  text: string;
  options: RecapPlayerOptions;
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
      stop();
    };
  }, [player]);

  const label =
    snap.state === "playing"
      ? "Pause"
      : snap.state === "paused"
        ? "Resume"
        : "Play";
  let n = 0;
  return (
    <>
      <div className="recap__controls">
        <button
          ref={playRef}
          type="button"
          className="btn"
          onClick={() =>
            snap.state === "playing" ? player.pause() : player.play()
          }
        >
          {label}
        </button>
        <button
          type="button"
          className="btn btn--outline"
          disabled={snap.state === "idle"}
          onClick={() => {
            player.stop();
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
