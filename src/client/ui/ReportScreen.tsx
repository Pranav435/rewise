import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BAND_NAMES } from "@shared/meter";
import { DEFAULT_LEVEL, type Level } from "@shared/level";
import type { Doubt, Gap, KeyPoint, Topic, UnfinishedTopic, Verdict } from "@shared/report";
import { joinTranscript } from "@shared/segment";
import { attachedMaterial } from "@shared/controller";
import { materialForRequest } from "@shared/material";
import { languageProfile } from "../../core/language";
import type { OutlineDoubt } from "@shared/api";
import {
  useMaterialState,
  useSessionController,
  useSessionState,
} from "../session/context";
import { isSampleReport } from "../pwa/install";
import { useAccount, useAccountStore } from "../account/store";
import { formatDuration as durationText } from "./history/format";
import { announce } from "./announce";
import { displayGaps, topicNamesLine } from "./gaps";
import { NotesPanel } from "./workspace/NotesPanel";
import { ToolsPanel } from "./workspace/ToolsPanel";
import { Workspace } from "./workspace/Workspace";
import { IconAnswer, IconTalk, VerdictIcon } from "./icons";
import { discardTalkPrimer, primeTalk } from "../talk/prime";
import { currentPageOverScreen, subscribeHomeSubview } from "./navigation";
import { AccountActions, BackButton } from "./TopBar";
import { InstallOfferHost } from "./install/InstallOfferHost";
import { LearnedCard } from "./memory/MemoryCards";
import type { EarlierResult } from "@shared/memory";

/**
 * The resource sheet is its own chunk. It is loaded ahead of the tap (idle, pointerdown, focus) and rendered
 * directly once loaded: a React.lazy boundary would suspend on first use even for a loaded chunk, and React
 * then holds the reveal back by its 300 ms fallback throttle (measured: 303 ms to open at 4x CPU).
 */
type SheetModule = typeof import("./ResourceSheet");
let sheetModule: SheetModule | null = null;
let sheetLoading: Promise<SheetModule> | null = null;
function preloadResourceSheet(): Promise<SheetModule> {
  if (sheetModule) return Promise.resolve(sheetModule);
  sheetLoading ??= import("./ResourceSheet").then(
    (m) => (sheetModule = m),
    (e: unknown) => {
      sheetLoading = null; // offline or a flaky fetch: the next hint or tap tries again
      throw e;
    },
  );
  return sheetLoading;
}
/** Talk it through's sheet: its own chunk, loaded ahead of the tap the same way. */
type TalkModule = typeof import("./talk/TalkSheet");
let talkModule: TalkModule | null = null;
let talkLoading: Promise<TalkModule> | null = null;
function preloadTalkSheet(): Promise<TalkModule> {
  if (talkModule) return Promise.resolve(talkModule);
  talkLoading ??= import("./talk/TalkSheet").then(
    (m) => (talkModule = m),
    (e: unknown) => {
      talkLoading = null;
      throw e;
    },
  );
  return talkLoading;
}
function hintSheet(): void {
  void preloadResourceSheet().catch(() => undefined);
  void preloadTalkSheet().catch(() => undefined);
}
type ResourceSpec = import("./ResourceSheet").ResourceSpec;
type OpenResource = (spec: ResourceSpec, trigger: HTMLButtonElement) => void;

const VERDICT_ORDER: Verdict[] = ["solid", "partial", "missed", "wrong"];
const VERDICT_TITLE: Record<Verdict, string> = {
  solid: "Solid",
  partial: "Partial",
  missed: "Missed",
  wrong: "Wrong",
};

const SLOW_ANALYSIS_MS = 20_000;

/** True once `active` has been continuously true for `ms`. */
function useAfter(active: boolean, ms: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!active) return;
    const id = window.setTimeout(() => setPast(true), ms);
    return () => {
      window.clearTimeout(id);
      setPast(false);
    };
  }, [active, ms]);
  return active && past;
}

export function clock(ms: number): string {
  const t = Math.floor(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}


function meterText(topic: Topic): string {
  const counts = VERDICT_ORDER.map(
    (v) => [v, topic.keyPoints.filter((k) => k.verdict === v).length] as const,
  )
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

/** One marked key point. What to do about it (gap fixes, practice) lives in Study tools, not here. */
function KeyPointItem({ kp }: { kp: KeyPoint }) {
  return (
    <li className="kp">
      <span>{kp.statement}</span>
      {kp.notesError ? (
        <span className="kp__notes-wrong">
          <span className="tag tag--wrong">Wrong in your notes</span>
          <span className="kp__notes-said">Your notes say: “{kp.notesError}”</span>
        </span>
      ) : (
        kp.source === "material" && <span className="tag">From your notes</span>
      )}
      {kp.evidence && (
        <span className="kp__quote">
          <span className="kp__said">You said:</span> “{kp.evidence}”
        </span>
      )}
      {kp.verdict === "wrong" && kp.correction && (
        <span className="kp__fix">
          <strong>Correction:</strong> {kp.correction}
        </span>
      )}
    </li>
  );
}

/** "today", "yesterday", "24 Nov" (with the year when it is not this year). */
function dayText(ms: number, now: number = Date.now()): string {
  const day = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((day(now) - day(ms)) / 86_400_000);
  if (days === 0) return "earlier today";
  if (days === 1) return "yesterday";
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return `on ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(ms)}`;
}

function TopicCard({ topic, earlier }: { topic: Topic; earlier?: EarlierResult }) {
  const headingId = `topic-${topic.id}`;
  return (
    <section className="topic" aria-labelledby={headingId}>
      <div className="stack">
        <h2 id={headingId}>{topic.title}</h2>
        <div className={`band band--${topic.band}`}>
          <p className="band__name">{BAND_NAMES[topic.band]}</p>
          {earlier && (
            <p className="band__prev">
              Last time, {dayText(earlier.startedAt)}: {BAND_NAMES[earlier.band]}
            </p>
          )}
          <div
            className="bar"
            role="meter"
            aria-label={`${topic.title} meter`}
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={topic.meter}
            aria-valuetext={meterText(topic)}
          >
            <div
              className="bar__fill"
              style={{ transform: `scaleX(${topic.meter})` }}
            />
          </div>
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
    </section>
  );
}

/** What the analysis is doing now, read from the partial report as it streams. Plain text, not announced. */
function analysisStep(
  hasOutline: boolean,
  topics: Array<{ full: Topic | null }>,
  doubts: Array<Doubt | OutlineDoubt>,
): string {
  if (!hasOutline) return "Finding your topics";
  if (topics.some((t) => !t.full)) return "Checking each topic";
  if (doubts.some((d) => !("answer" in d))) return "Answering your doubts";
  return "Finishing your report";
}

function DoubtItem({ doubt }: { doubt: Doubt | OutlineDoubt }) {
  const answer = "answer" in doubt ? doubt.answer : null;
  return (
    <article className="doubt">
      <h3>{doubt.question}</h3>
      <p className="kp__quote">
        <span className="kp__said">You asked:</span> “{doubt.quote}”
      </p>
      {answer ? <p className="doubt__a">{answer}</p> : <Skeleton kind="doubt" />}
    </article>
  );
}

function Gaps({ gaps }: { gaps: Gap[] }) {
  const shown = displayGaps(gaps);
  if (shown.length === 0) return null;
  return (
    <div className="notices">
      {shown.map((g) => (
        <p key={`${g.fromMs}-${g.toMs}`} className="notice">
          Rewise couldn't hear you from {clock(g.fromMs)} to {clock(g.toMs)}.
        </p>
      ))}
    </div>
  );
}

/** The teacher's tally: how many key points got each mark, across every topic. Words and counts, no score. */
function ReportStats({ topics }: { topics: Topic[] }) {
  const all = topics.flatMap((t) => t.keyPoints);
  if (all.length === 0) return null;
  return (
    <p className="report-stats">
      {VERDICT_ORDER.map((v) => {
        const n = all.filter((k) => k.verdict === v).length;
        if (n === 0) return null;
        return (
          <span key={v} className={`report-stat group--${v}`}>
            <VerdictIcon verdict={v} />
            {n} {VERDICT_TITLE[v].toLowerCase()}
          </span>
        );
      })}
    </p>
  );
}

/**
 * Topics the report could not check, because it ran out of time (src/shared/config.ts REPORT_DEADLINE_MS) or their
 * pass failed: named, with a way to check the session again. The rest of the report stands meanwhile.
 */
function UnfinishedNote({
  topics,
  onCheck,
  checking,
}: {
  topics: readonly UnfinishedTopic[];
  onCheck: () => void;
  /** The report is being checked again right now. */
  checking: boolean;
}) {
  const one = topics.length === 1;
  return (
    <section className="card guest-card" aria-labelledby="unfinished-h">
      <h2 id="unfinished-h">Not checked yet</h2>
      <p className="small muted">
        Rewise couldn't finish checking {one ? "this topic" : "these topics"}: {topics.map((t) => t.title).join(", ")}.
      </p>
      <div className="row">
        <button
          type="button"
          className="btn btn--outline"
          aria-disabled={checking}
          onClick={() => {
            if (!checking) onCheck();
          }}
        >
          {checking ? "Checking…" : "Check again"}
        </button>
      </div>
    </section>
  );
}

/**
 * The report on screen being checked again (notes added to it, or Check again). It stays where it is meanwhile, and if
 * the check fails it is still the report shown, with a way to try again (owner, 2026-12-13).
 */
function RecheckNote({ recheck, onRetry }: { recheck: "checking" | "failed"; onRetry: () => void }) {
  if (recheck === "checking") {
    return (
      <p className="status-line recheck-line">
        <span className="spinner" aria-hidden="true" />
        Checking your report again. This one stays here until the new one is ready.
      </p>
    );
  }
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    <section className="card guest-card" aria-labelledby="recheck-h">
      <h2 id="recheck-h">Couldn't update your report</h2>
      <p className="small muted">
        {offline
          ? "You're offline. This is your report from before, and Rewise tries again when you're back online."
          : "This is your report from before. Try again in a moment."}
      </p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={onRetry}>
          Try again
        </button>
      </div>
    </section>
  );
}

/**
 * Without an account: this report is gone once Rewise closes. Signing in now keeps it: the account takes over this
 * phone's sessions when it signs in (src/client/session/engine.ts syncWithAccount).
 */
function GuestReportNote() {
  const account = useAccount();
  const accounts = useAccountStore();
  if (account?.mode !== "guest" || !accounts) return null;
  return (
    <section className="card guest-card" aria-labelledby="guest-report-h">
      <h2 id="guest-report-h">This report isn't saved</h2>
      <p className="small muted">Without an account it's gone when you close Rewise. Sign in now to keep it.</p>
      <div className="row">
        <button type="button" className="btn btn--outline" onClick={() => accounts.leaveGuest()}>
          Sign in to save it
        </button>
      </div>
    </section>
  );
}

export default function ReportScreen() {
  const controller = useSessionController();
  const state = useSessionState();
  const material = useMaterialState();
  const [level, setLevel] = useState<Level>(DEFAULT_LEVEL);
  const [resource, setResource] = useState<ResourceSpec | null>(null);
  const [talking, setTalking] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const slow = useAfter(state.status === "analysing", SLOW_ANALYSIS_MS);
  // A page opened from the top bar hides the report: nothing of its own should pop up over that page.
  const covered = useSyncExternalStore(subscribeHomeSubview, currentPageOverScreen, () => null) !== null;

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
    state.status === "failed" ||
    (state.report?.status === "failed" && state.status === "report")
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
  const recheckAgain = () => controller.dispatch({ type: "REANALYSE" });
  const recheckNote = state.status === "report" && state.recheck && <RecheckNote recheck={state.recheck} onRetry={recheckAgain} />;
  // Rewise ended this session because it couldn't hear the student: the report is of what it heard before then.
  const endedNote = state.status === "report" && state.endedBy === "inaudible" && (
    <p className="status-line">Rewise couldn't hear you, so it ended the session. This report covers what you said before that.</p>
  );
  const report = state.report;

  // Warm the sheet chunk once the report is complete and the browser is idle; pointerdown/focus on any
  // button covers a tap that comes first.
  const reportReady = state.status === "report" && report?.status === "complete";
  useEffect(() => {
    if (!reportReady) return;
    const hint = () => hintSheet();
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(hint, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(hint, 300);
    return () => window.clearTimeout(id);
  }, [reportReady]);
  // Memoised: a new object would restart an open resource sheet's request.
  const language = useMemo(() => languageProfile(state.segments), [state.segments]);
  // The student's last result on each topic ("Last time, yesterday: Getting there"), from reports on this phone.
  const [earlier, setEarlier] = useState<{ sessionId: string; results: Record<string, EarlierResult> } | null>(null);
  useEffect(() => {
    if (!reportReady || !report) return;
    let live = true;
    void controller.memory.earlierResults(report).then(
      (results) => live && setEarlier({ sessionId: report.sessionId, results }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [controller, reportReady, report]);
  const earlierFor = (topicId: string): EarlierResult | undefined =>
    earlier && earlier.sessionId === report?.sessionId ? earlier.results[topicId] : undefined;

  const failed = branch === "failed";
  const insufficient = branch === "insufficient";
  const analysing = !failed && !insufficient && (state.status !== "report" || !report);

  let topics: Array<{ id: string; title: string; full: Topic | null }> = [];
  let doubts: Array<Doubt | OutlineDoubt> = [];
  let gaps: Gap[] = state.gaps;
  let meta: string | null = null;
  let topicNames = "";

  if (report && !analysing && !failed) {
    topics = report.topics.map((t) => ({ id: t.id, title: t.title, full: t }));
    doubts = report.doubts;
    gaps = report.gaps;
    meta = `${durationText(report.durationMs)} · ${report.topics.length} ${report.topics.length === 1 ? "topic" : "topics"}`;
    topicNames = topicNamesLine(report.topics);
  } else if (!failed) {
    const p = state.partial;
    const full = new Map((p?.topics ?? []).map((t) => [t.id, t]));
    topics = (p?.outline?.topics ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      full: full.get(t.id) ?? null,
    }));
    for (const t of p?.topics ?? []) {
      if (!topics.some((x) => x.id === t.id))
        topics.push({ id: t.id, title: t.title, full: t });
    }
    const answered = new Map((p?.doubts ?? []).map((d) => [d.id, d]));
    doubts = (p?.outline?.doubts ?? []).map((d) => answered.get(d.id) ?? d);
    for (const d of p?.doubts ?? [])
      if (!doubts.some((x) => x.id === d.id)) doubts.push(d);
    meta = `${durationText(state.elapsedMs)}${topics.length ? ` · ${topics.length} ${topics.length === 1 ? "topic" : "topics"}` : ""}`;
  }

  const transcript = joinTranscript(state.segments);
  // Safari does not focus a button on tap; focus it so the sheet returns focus here on close.
  const openResource: OpenResource = (spec, trigger) => {
    trigger.focus();
    if (sheetModule) setResource(spec);
    else
      void preloadResourceSheet().then(
        () => setResource(spec),
        () => announce("Couldn't open this. Check your connection and try again."),
      );
  };
  const complete = !analysing && report?.status === "complete";
  const canRecap = complete && !!report && report.topics.length > 0;
  const canCheckNotes = complete && !!report && !isSampleReport(report);
  const canTalk = complete && !!report && !isSampleReport(report) && report.topics.length > 0;
  /** Inside the tap: the microphone's audio and the voice are primed here (iOS), then the sheet opens. */
  const openTalk = (trigger: HTMLButtonElement) => {
    trigger.focus();
    primeTalk();
    if (talkModule) setTalking(true);
    else
      void preloadTalkSheet().then(
        () => setTalking(true),
        () => {
          discardTalkPrimer();
          announce("Couldn't open this. Check your connection and try again.");
        },
      );
  };
  let main;
  let dock;
  if (failed) {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    main = (
      <div className="ws-main">
        <div className="report-head">
          <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
            Your session is saved
          </h1>
          <p className="lede">
            {offline
              ? "You're offline. Rewise will make your report when you're back online."
              : "Rewise couldn't make the report this time."}
          </p>
        </div>
        <div>
          <button type="button" className="btn" onClick={() => controller.retryAnalysis()}>
            Try again
          </button>
        </div>
      </div>
    );
  } else if (insufficient && report) {
    main = (
      <div className="ws-main">
        <div className="report-head">
          <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
            Not enough to assess yet
          </h1>
          <p className="lede">
            This session was too short or too quiet for a fair report. Try explaining one topic out loud for a
            minute or two.
          </p>
        </div>
        {endedNote}
        {recheckNote}
        <Gaps gaps={report.gaps} />
        {report.doubts.length > 0 && (
          <section className="card doubts" aria-labelledby="doubts-h">
            <h2 id="doubts-h">Your doubts</h2>
            {report.doubts.map((d) => (
              <DoubtItem key={d.id} doubt={d} />
            ))}
          </section>
        )}
      </div>
    );
  } else {
    main = (
      <div className="ws-main">
        <header className="report-hero">
          <div className="report-head">
            <h1 id="report-heading" tabIndex={-1} ref={headingRef}>
              Your report
            </h1>
            <p className="meta">{meta}</p>
            {topicNames && (
              <p className="meta meta--topics" title={topicNames}>
                {topicNames}
              </p>
            )}
            {complete && report && <ReportStats topics={report.topics} />}
            {analysing && <span className="visually-hidden">Preparing your report</span>}
            {analysing && (
              <p className="status-line" aria-hidden="true">
                <span className="spinner" />
                {material.status === "uploading"
                  ? `Reading your notes${material.waiting > 0 ? ` (${material.waiting + 1} left)` : ""}`
                  : analysisStep(!!state.partial?.outline, topics, doubts)}
              </p>
            )}
            {analysing && slow && (
              <p className="meta">Still working on your report. It's saved, so you can leave and come back.</p>
            )}
          </div>
        </header>
        {endedNote}
        {recheckNote}

        {analysing && topics.length === 0 && (
          <div className="topic" aria-hidden="true">
            <span className="skel skel--title" />
            <Skeleton kind="topic" />
          </div>
        )}

        {topics.map((t) =>
          t.full ? (
            <TopicCard key={t.id} topic={t.full} earlier={earlierFor(t.id)} />
          ) : (
            <section key={t.id} className="topic" aria-labelledby={`topic-${t.id}`}>
              <h2 id={`topic-${t.id}`}>{t.title}</h2>
              <Skeleton kind="topic" />
            </section>
          ),
        )}

        {complete && report?.unfinished && report.unfinished.length > 0 && (
          <UnfinishedNote topics={report.unfinished} onCheck={recheckAgain} checking={state.recheck === "checking"} />
        )}

        <Gaps gaps={gaps} />

        {doubts.length > 0 && (
          <section className="card doubts" aria-labelledby="doubts-h">
            <h2 id="doubts-h">Your doubts</h2>
            {doubts.map((d) => (
              <DoubtItem key={d.id} doubt={d} />
            ))}
          </section>
        )}

        {complete && report && !isSampleReport(report) && doubts.length === 0 && (
          <p className="meta doubts-none">
            No doubts this time. Next time, say what you're unsure about out loud and the answer will be here.
          </p>
        )}

        {complete && report && <LearnedCard sessionId={report.sessionId} />}
        {complete && report && !isSampleReport(report) && <GuestReportNote />}
      </div>
    );
  }

  if (!analysing) {
    dock = (
      <div className="report-actions">
        {canTalk && (
          <button type="button" className="btn btn--outline" onClick={(e) => openTalk(e.currentTarget)}>
            <IconTalk />
            Talk it through
          </button>
        )}
        <button type="button" className="btn btn--primary" onClick={done}>
          Done
        </button>
      </div>
    );
  } else if (slow) {
    dock = (
      <div className="report-actions">
        <button type="button" className="btn btn--outline" onClick={done}>
          Back to home
        </button>
      </div>
    );
  }

  return (
    <div className="ws-root" onPointerDownCapture={hintSheet} onFocusCapture={hintSheet}>
      <Workspace
        className="ws--report"
        brand={<BackButton text="Sessions" label="Back to your sessions" onClick={done} />}
        actions={<AccountActions />}
        main={main}
        mainLabel="Report"
        mainIcon={<IconAnswer />}
        notes={<NotesPanel mode="report" canAdd={canCheckNotes} />}
        tools={
          <ToolsPanel
            report={complete ? (report ?? null) : null}
            canRecap={canRecap}
            canCheckNotes={canCheckNotes}
            canTalk={canTalk}
            level={level}
            sessionId={report?.sessionId ?? null}
            onOpen={openResource}
            onTalk={openTalk}
          />
        }
        dock={dock}
        followMaterial="report"
      />
      {!covered && <InstallOfferHost />}

      {talking && talkModule && report && (
        <talkModule.default report={report} language={language} onClose={() => setTalking(false)} />
      )}

      {resource && sheetModule && (
        <sheetModule.default
          spec={resource}
          sessionId={report?.sessionId ?? null}
          level={level}
          transcript={transcript}
          language={language}
          material={materialForRequest(attachedMaterial(material))}
          onClose={() => setResource(null)}
        />
      )}
    </div>
  );
}
