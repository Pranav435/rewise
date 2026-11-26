import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BAND_NAMES } from "@shared/meter";
import { DEFAULT_LEVEL, type Level } from "@shared/level";
import type { Doubt, Gap, KeyPoint, Topic, Verdict } from "@shared/report";
import { joinTranscript } from "@shared/segment";
import type { OutlineDoubt } from "@shared/api";
import { useMaterialState, useSessionController, useSessionState } from "../session/context";
import { VerdictIcon } from "./icons";
import { InstallOfferHost } from "./install/InstallOfferHost";

const ResourceSheet = lazy(() => import("./ResourceSheet"));

const VERDICT_ORDER: Verdict[] = ["solid", "partial", "missed", "wrong"];
const VERDICT_TITLE: Record<Verdict, string> = { solid: "Solid", partial: "Partial", missed: "Missed", wrong: "Wrong" };

export function clock(ms: number): string {
  const t = Math.floor(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function durationText(ms: number): string {
  if (ms < 60_000) return "Under 1 min";
  return `${Math.round(ms / 60_000)} min`;
}

function meterText(topic: Topic): string {
  const counts = VERDICT_ORDER.map((v) => [v, topic.keyPoints.filter((k) => k.verdict === v).length] as const)
    .filter(([, n]) => n > 0)
    .map(([v, n]) => `${n} ${v.toLowerCase()}`);
  return `${BAND_NAMES[topic.band]}. ${counts.join(", ")}.`;
}

function Skeleton({ kind }: { kind: "topic" | "doubt" }) {
  return (
    <div className="stack" aria-hidden="true">
      {kind === "topic" ? (
        <>
          <span className="skel skel--bar" />
          <span className="skel" />
          <span className="skel skel--w80" />
        </>
      ) : (
        <>
          <span className="skel" />
          <span className="skel skel--w60" />
        </>
      )}
    </div>
  );
}

function KeyPointItem({ kp }: { kp: KeyPoint }) {
  return (
    <li className="kp">
      <span>{kp.statement}</span>
      {kp.evidence && <span className="kp__quote">You said: “{kp.evidence}”</span>}
      {kp.verdict === "wrong" && kp.correction && (
        <span className="kp__fix">
          <strong>Correction:</strong> {kp.correction}
        </span>
      )}
    </li>
  );
}

function TopicCard({ topic, onExam }: { topic: Topic; onExam: (topic: Topic, trigger: HTMLButtonElement) => void }) {
  const headingId = `topic-${topic.id}`;
  return (
    <section className="topic" aria-labelledby={headingId}>
      <h2 id={headingId}>{topic.title}</h2>
      <div className="band">
        <p className="band__name">{BAND_NAMES[topic.band]}</p>
        <div
          className="bar"
          role="meter"
          aria-label={`${topic.title} meter`}
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={topic.meter}
          aria-valuetext={meterText(topic)}
        >
          <div className="bar__fill" style={{ transform: `scaleX(${topic.meter})` }} />
        </div>
      </div>
      {VERDICT_ORDER.map((v) => {
        const kps = topic.keyPoints.filter((k) => k.verdict === v);
        if (kps.length === 0) return null;
        return (
          <div key={v} className={`group group--${v}`}>
            <h3 className="group__title">
              <VerdictIcon verdict={v} />
              {VERDICT_TITLE[v]}
            </h3>
            <ul className="kp-list">
              {kps.map((kp) => (
                <KeyPointItem key={kp.id} kp={kp} />
              ))}
            </ul>
          </div>
        );
      })}
      <button type="button" className="btn btn--outline" onClick={(e) => onExam(topic, e.currentTarget)}>
        Exam-ready answer
      </button>
    </section>
  );
}

function DoubtItem({ doubt }: { doubt: Doubt | OutlineDoubt }) {
  const answer = "answer" in doubt ? doubt.answer : null;
  return (
    <article className="stack">
      <h3>{doubt.question}</h3>
      <p className="kp__quote">You asked: “{doubt.quote}”</p>
      {answer ? <p>{answer}</p> : <Skeleton kind="doubt" />}
    </article>
  );
}

function Gaps({ gaps }: { gaps: Gap[] }) {
  return (
    <>
      {gaps.map((g) => (
        <p key={`${g.fromMs}-${g.toMs}`} className="notice">
          Rewise couldn't hear you from {clock(g.fromMs)} to {clock(g.toMs)}.
        </p>
      ))}
    </>
  );
}

export default function ReportScreen() {
  const controller = useSessionController();
  const state = useSessionState();
  const material = useMaterialState();
  const [level, setLevel] = useState<Level>(DEFAULT_LEVEL);
  const [exam, setExam] = useState<Topic | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    void controller.settings.get().then((s) => {
      if (live && s.level) setLevel(s.level);
    });
    return () => {
      live = false;
    };
  }, [controller]);

  const branch =
    state.status === "failed" || (state.report?.status === "failed" && state.status === "report")
      ? "failed"
      : state.status === "report" && state.report?.status === "insufficient"
        ? "insufficient"
        : state.status === "report" && state.report
          ? "report"
          : "analysing";
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [branch]);

  const done = () => controller.dispatch({ type: "CLOSE" });
  const doneButton = (
    <div className="screen__actions">
      <button type="button" className="btn btn--primary" onClick={done}>
        Done
      </button>
    </div>
  );

  const report = state.report;
  const failed = state.status === "failed" || (report?.status === "failed" && state.status === "report");

  if (failed) {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    return (
      <main className="screen">
        <div className="screen__body">
          <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
            Your session is saved
          </h1>
          <p className="lede">
            {offline
              ? "You're offline. Rewise will make your report when you're back online."
              : "Rewise couldn't make the report this time."}
          </p>
          <div>
            <button type="button" className="btn" onClick={() => controller.retryAnalysis()}>
              Try again
            </button>
          </div>
        </div>
        {doneButton}
      </main>
    );
  }

  if (report?.status === "insufficient" && state.status === "report") {
    return (
      <main className="screen">
        <div className="screen__body">
          <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
            Not enough to assess yet
          </h1>
          <p className="lede">
            This session was too short or too quiet for a fair report. Try explaining one topic out loud for a
            minute or two.
          </p>
          <Gaps gaps={report.gaps} />
          {report.doubts.length > 0 && (
            <section className="stack" aria-labelledby="doubts-h">
              <h2 id="doubts-h">Your doubts</h2>
              {report.doubts.map((d) => (
                <DoubtItem key={d.id} doubt={d} />
              ))}
            </section>
          )}
        </div>
        {doneButton}
      </main>
    );
  }

  const analysing = state.status !== "report" || !report;
  let topics: Array<{ id: string; title: string; full: Topic | null }> = [];
  let doubts: Array<Doubt | OutlineDoubt> = [];
  let gaps: Gap[] = state.gaps;
  let meta: string | null = null;

  if (report && !analysing) {
    topics = report.topics.map((t) => ({ id: t.id, title: t.title, full: t }));
    doubts = report.doubts;
    gaps = report.gaps;
    meta = `${durationText(report.durationMs)} · ${report.topics.length} ${report.topics.length === 1 ? "topic" : "topics"}`;
  } else {
    const p = state.partial;
    const full = new Map((p?.topics ?? []).map((t) => [t.id, t]));
    topics = (p?.outline?.topics ?? []).map((t) => ({ id: t.id, title: t.title, full: full.get(t.id) ?? null }));
    for (const t of p?.topics ?? []) {
      if (!topics.some((x) => x.id === t.id)) topics.push({ id: t.id, title: t.title, full: t });
    }
    const answered = new Map((p?.doubts ?? []).map((d) => [d.id, d]));
    doubts = (p?.outline?.doubts ?? []).map((d) => answered.get(d.id) ?? d);
    for (const d of p?.doubts ?? []) if (!doubts.some((x) => x.id === d.id)) doubts.push(d);
    meta = `${durationText(state.elapsedMs)}${topics.length ? ` · ${topics.length} ${topics.length === 1 ? "topic" : "topics"}` : ""}`;
  }

  const transcript = joinTranscript(state.segments);

  return (
    <main className="screen">
      <div className="screen__body">
        <header className="stack">
          <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
            Your report
          </h1>
          <p className="meta">{meta}</p>
          {analysing && <span className="visually-hidden">Preparing your report</span>}
        </header>

        {analysing && topics.length === 0 && (
          <div className="topic" aria-hidden="true">
            <span className="skel skel--title" />
            <Skeleton kind="topic" />
          </div>
        )}

        {topics.map((t) =>
          t.full ? (
            <TopicCard
              key={t.id}
              topic={t.full}
              onExam={(topic, trigger) => {
                trigger.focus();
                setExam(topic);
              }}
            />
          ) : (
            <section key={t.id} className="topic" aria-labelledby={`topic-${t.id}`}>
              <h2 id={`topic-${t.id}`}>{t.title}</h2>
              <Skeleton kind="topic" />
            </section>
          ),
        )}

        <Gaps gaps={gaps} />

        {doubts.length > 0 && (
          <section className="topic" aria-labelledby="doubts-h">
            <h2 id="doubts-h">Your doubts</h2>
            {doubts.map((d) => (
              <DoubtItem key={d.id} doubt={d} />
            ))}
          </section>
        )}
      </div>
      {!analysing && doneButton}
      <InstallOfferHost />

      {exam && (
        <Suspense fallback={null}>
          <ResourceSheet
            topic={exam}
            level={level}
            transcript={transcript}
            material={material.status === "ready" ? material.digest : null}
            onClose={() => setExam(null)}
          />
        </Suspense>
      )}
    </main>
  );
}
