import { useEffect, useState } from "react";
import type { Level } from "@shared/level";
import type { MaterialDigest } from "@shared/material";
import type { Topic } from "@shared/report";
import { useSessionController } from "../session/context";
import { Sheet } from "./Sheet";
import { announce } from "./announce";

interface Props {
  topic: Topic;
  level: Level;
  transcript: string;
  material: MaterialDigest | null;
  onClose: () => void;
}

/** Streams the exam-ready answer for one topic into a bottom sheet. */
export default function ResourceSheet({ topic, level, transcript, material, onClose }: Props) {
  const controller = useSessionController();
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    let live = true;
    void (async () => {
      try {
        for await (const chunk of controller.streamResource(
          { kind: "exam-answer", topic, level, transcript, material },
          ac.signal,
        )) {
          if (!live) return;
          setText((t) => t + chunk);
        }
        if (!live) return;
        setDone(true);
        announce("Exam-ready answer is ready.");
      } catch (e) {
        if (!live || ac.signal.aborted) return;
        setError(e instanceof Error && e.message ? e.message : "Rewise couldn't make this answer.");
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [controller, topic, level, transcript, material, attempt]);

  function retry() {
    setText("");
    setError(null);
    setDone(false);
    setAttempt((a) => a + 1);
  }

  return (
    <Sheet title={`Exam-ready answer: ${topic.title}`} onClose={onClose}>
      {error ? (
        <>
          <p>{error}</p>
          <button type="button" className="btn" onClick={retry}>
            Try again
          </button>
        </>
      ) : text ? (
        <p className="answer" aria-busy={!done}>
          {text}
        </p>
      ) : (
        <div className="stack" aria-hidden="true">
          <span className="skel" />
          <span className="skel" />
          <span className="skel skel--w80" />
          <span className="skel skel--w60" />
        </div>
      )}
      {!text && !error && <span className="visually-hidden">Preparing your answer</span>}
      <button type="button" className="btn btn--outline btn--block" onClick={onClose}>
        Close
      </button>
    </Sheet>
  );
}
