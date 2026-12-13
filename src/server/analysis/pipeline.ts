/**
 * Analysis pipeline. Platform neutral: no Workers-only globals, no Node APIs (the Node eval runner imports it).
 * Order of events: outline, then topic and doubt events as each finishes, then done (or error).
 * Logging: counts and timings only. Never transcript text, quotes, evidence, answers or file contents.
 */
import { applyEvidenceChecks, locateQuote, normaliseText } from "../../core/evidence";
import type { Syllabus } from "@shared/syllabus";
import { curriculumPrompt, type CurriculumPrompt } from "../syllabus/context";
import type { EvidenceOutcome } from "@shared/evidence";
import { detectParkedDoubts } from "../../core/doubt";
import { languageProfile, languageProfileOfText, pickLanguage } from "../../core/language";
import { cleanNoteText, sameNote } from "../../core/memory";
import { talkMarkers } from "../../core/talk";
import { PlainTextFilter } from "../../core/plain-text";
import { VOICE_SCRIPTS, isRecapVoiceLang, ownScriptVoiceLang, type LanguageProfile, type RecapVoiceLang } from "@shared/language";
import { checkReportIntegrity, finaliseTopic } from "../../core/report-integrity";
import type {
  AnalyseRequest,
  LearnMemoryRequest,
  LearnMemoryResponse,
  OutlineDoubt,
  OutlineTopic,
  PracticeCheckRequest,
  PracticeCheckResponse,
  RecapSpeechRequest,
  RecapSpeechResponse,
  ReportEvent,
  ResourceRequest,
} from "@shared/api";
import { EXAM_ANSWER_MAX_WORDS, MIN_WORDS_FOR_ANALYSIS, RECAP_MAX_WORDS, RECAP_MIN_WORDS, REPORT_DEADLINE_MS } from "@shared/config";
import { FIRST_LEARNED_KINDS, LEARN_MAX_WORDS, MAX_OBSERVATIONS, type MemoryObservation } from "@shared/memory";
import type { Level } from "@shared/level";
import { LlmError, LlmQuotaError, QUOTA_MESSAGE, type LlmClient, type LlmContent } from "@shared/llm";
import { MAX_MATERIAL_FACTS, shareByTopic, shareFacts, uniqueTopics, type MaterialDigest } from "@shared/material";
import {
  KEY_POINTS_MAX,
  KEY_POINTS_TARGET_MIN,
  ReportSchema,
  type Doubt,
  type KeyPoint,
  type Report,
  type Topic,
  type Verdict,
} from "@shared/report";
import { joinTranscript } from "@shared/segment";
import { z } from "zod";
import { toJsonSchema } from "../llm/json-schema";
import {
  DoubtsOutputSchema,
  MaterialOutputSchema,
  MemoryOutputSchema,
  memoryPrompt,
  OutlineOutputSchema,
  PracticeCheckOutputSchema,
  practiceCheckPrompt,
  TopicOutputSchema,
  doubtsPrompt,
  materialPrompt,
  outlinePrompt,
  RECAP_RESIZE_PURPOSE,
  RecapCutOutputSchema,
  joinRecap,
  recapCutPrompt,
  recapResizePrompt,
  recapSentences,
  type RecapSentence,
  resourceLanguageRule,
  resourcePrompt,
  speechScriptPrompt,
  SpeechScriptOutputSchema,
  topicPrompt,
  type MaterialOutput,
  type Need,
  type PromptParts,
  type TopicOutput,
} from "./prompts";

export interface AnalysisDeps {
  llm: LlmClient;
  /**
   * The official syllabus of the student's board and class, when they chose a board and it is cached
   * (src/server/syllabus). Each pass then holds the report to it, with the chapters that match its own focus.
   */
  syllabus?: Syllabus | null;
  log?: (event: string, data: Record<string, number | string | boolean>) => void;
  concurrency?: number;
  /** Wait before the one retry (jittered ±25%). Default RETRY_DELAY_MS; tests pass 0. */
  retryDelayMs?: number;
  /** How long a report may take (REPORT_DEADLINE_MS); tests pass less. */
  deadlineMs?: number;
  /**
   * A PDF's text (Workers AI's converter), read here so a long PDF can be digested in parts. Absent (mock mode, unit
   * tests): the PDF goes to the model as a document block, which the adapter converts and cuts at MAX_NOTES_PDF_CHARS.
   */
  pdfToText?: (bytes: Uint8Array) => Promise<string>;
}

/** The syllabus lines for one pass, chosen by what that pass is about. */
export function curriculumFor(deps: AnalysisDeps, focus: string): CurriculumPrompt | undefined {
  return deps.syllabus ? curriculumPrompt(deps.syllabus, focus) : undefined;
}

/**
 * Hosted models answer "overloaded" or "rate limited" in bursts (Workers AI 3040, HTTP 429 / 503); the usual
 * guidance is to back off with jitter before retrying. An immediate retry usually meets the same overload.
 */
export const RETRY_DELAY_MS = 2000;

/**
 * The report's time (REPORT_DEADLINE_MS), shared out: the outline is needed by OUTLINE_SHARE of it, so the topics have
 * time after it even when it falls back to Workers AI. A retry, or a topic's second try for more key points, starts
 * only with the time it needs still left; the first output stands otherwise.
 */
export const OUTLINE_SHARE = 0.7;
const MIN_RETRY_MS = 20_000;
const SECOND_TRY_MIN_MS = 30_000;
const BUSY_MESSAGE = "Rewise is busy right now. Your session is saved: try again in a minute.";

const timeLeft = (deadlineAt: number | undefined): number => (deadlineAt === undefined ? Infinity : deadlineAt - now());

export const DOUBT_FALLBACK_ANSWER = "Rewise couldn't answer this one. Try asking it again in your next session.";
const MORE_KEY_POINTS = "Return at least 3 key points.";
const QUOTE_VERBATIM =
  "Most of your evidence quotes are not in the transcript. Copy each evidence quote character for character from the transcript, in the transcript's own script (Devanagari stays Devanagari), even where you write corrections in Roman script.";
const MAX_TOPICS = 6;

const MAX_TOKENS = { outline: 8_000, topic: 16_000, doubts: 8_000, material: 16_000, resource: 8_000, check: 2_000, speech: 4_000, memory: 6_000, cut: 3_000 } as const;

const now = (): number => Date.now();
const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

const analysisFailed = (): ReportEvent => ({
  type: "error",
  error: { error: "analysis_failed", message: "The analysis did not finish. Try again.", retryable: true },
});

/** The model's daily allowance is used up: the session stays saved, and the student is told when to try again. */
const quotaUsedUp = (): ReportEvent => ({
  type: "error",
  error: { error: "upstream_unavailable", message: QUOTA_MESSAGE, retryable: true },
});
/** The analysis failed: why, for the student, when it is something they can act on. */
const failedBecause = (error: unknown): ReportEvent => (error instanceof LlmQuotaError ? quotaUsedUp() : analysisFailed());

/** The deadline came before anything could be shown: the session stays saved for another try. */
const analysisBusy = (): ReportEvent => ({
  type: "error",
  error: { error: "upstream_unavailable", message: BUSY_MESSAGE, retryable: true },
});

// ------------------------------------------------------------------ LLM calls

/**
 * Loggable failure reason. LlmError messages are fixed adapter strings and status codes (never prompt or transcript
 * text); anything else is reduced to its class name.
 */
export function failureReason(error: unknown): string {
  if (error instanceof LlmError) return error.message;
  return error instanceof Error ? error.name : typeof error;
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * One retry on a retryable LlmError, after a short jittered pause, if the deadline leaves time for it. `call` is told
 * whether it is the retry.
 */
async function withRetry<T>(call: (retry: boolean) => Promise<T>, delayMs: number, signal?: AbortSignal, deadlineAt?: number): Promise<T> {
  try {
    return await call(false);
  } catch (error) {
    if (!(error instanceof LlmError) || !error.retryable || signal?.aborted || timeLeft(deadlineAt) < MIN_RETRY_MS) throw error;
    await pause(delayMs * (0.75 + Math.random() * 0.5), signal);
    if (signal?.aborted) throw error;
    return call(true);
  }
}

function structured<T>(
  deps: AnalysisDeps,
  purpose: string,
  prompt: PromptParts,
  schema: z.ZodType<T>,
  effort: "low" | "medium",
  maxTokens: number,
  signal?: AbortSignal,
  extra: LlmContent[] = [],
  deadlineAt?: number,
): Promise<T> {
  return withRetry(
    (retry) =>
      deps.llm.structured(
        {
          purpose,
          system: prompt.system,
          content: [...prompt.content, ...extra],
          schema,
          jsonSchema: toJsonSchema(schema),
          effort,
          maxTokens,
          ...(retry ? { retry } : {}),
          ...(deadlineAt === undefined ? {} : { deadlineAt }),
        },
        signal,
      ),
    deps.retryDelayMs ?? RETRY_DELAY_MS,
    signal,
    deadlineAt,
  );
}

// ------------------------------------------------------------------ small async pool

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs jobs with bounded concurrency and yields each result as it settles. */
async function* pool<T>(jobs: ReadonlyArray<() => Promise<T>>, concurrency: number): AsyncGenerator<Settled<T>> {
  const running = new Map<number, Promise<{ id: number; result: Settled<T> }>>();
  let next = 0;
  while (next < jobs.length || running.size > 0) {
    while (next < jobs.length && running.size < Math.max(1, concurrency)) {
      const id = next++;
      running.set(
        id,
        jobs[id]!().then(
          (value) => ({ id, result: { ok: true as const, value } }),
          (error: unknown) => ({ id, result: { ok: false as const, error } }),
        ),
      );
    }
    const done = await Promise.race(running.values());
    running.delete(done.id);
    yield done.result;
  }
}

// ------------------------------------------------------------------ topic pass

/** Prefixes that flip a word's meaning; speech recognition often splits them off ("an aerobic" for "anaerobic"). */
const MEANING_PREFIXES = new Set(["an", "un", "in", "non", "dis", "de"]);

/**
 * True when the quoted evidence holds a prefix split off a word whose joined form is in the reference statement:
 * the "false" claim is a recognition error, not the student's. Measured 2026-11-29: gpt-oss-120b marked
 * "an aerobic respiration" wrong in about two of three runs despite the prompt rule.
 */
export function hasSplitPrefix(evidence: string, statement: string): boolean {
  const words = evidence.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const reference = statement.toLowerCase();
  for (let i = 0; i + 1 < words.length; i++) {
    const [prefix, rest] = [words[i]!, words[i + 1]!];
    if (MEANING_PREFIXES.has(prefix) && rest.length >= 3 && reference.includes(prefix + rest)) return true;
  }
  return false;
}

/**
 * The verdict the needs give (owner, 2026-12-12: "very flaky on the correct vs partial vs wrong thing"). Judging one
 * idea at a time is far steadier than one overall grade, so the needs decide solid, partial and missed: every need
 * stated is solid, every need absent is missed, anything between is partial. Wrong takes both a contradicted need and
 * the model's own "wrong" (a false wrong is the most harmful mistake, so when the two disagree it is partial, as the
 * prompt asks when unsure). Without needs (an older or a fake model), the model's verdict stands.
 */
export function verdictFromNeeds(needs: readonly Need[] | undefined, modelVerdict: Verdict): Verdict {
  if (!needs || needs.length === 0) return modelVerdict;
  const contradicted = needs.some((n) => n.said === "contradicted");
  if (contradicted) return modelVerdict === "wrong" ? "wrong" : "partial";
  if (modelVerdict === "wrong") return "partial";
  if (needs.every((n) => n.said === "stated")) return "solid";
  if (needs.every((n) => n.said === "absent")) return "missed";
  return "partial";
}

function toKeyPoints(output: TopicOutput, topicId: string, log?: (event: string, data: Record<string, string | number | boolean>) => void): KeyPoint[] {
  const drafts = output.keyPoints.filter((k) => k.statement.trim().length > 0);
  const ordered =
    drafts.length > KEY_POINTS_MAX
      ? [...drafts.filter((k) => k.importance === "core"), ...drafts.filter((k) => k.importance !== "core")]
      : drafts;
  return ordered.slice(0, KEY_POINTS_MAX).map((k, i): KeyPoint => {
    const evidence = k.evidence && k.evidence.trim() ? k.evidence.trim() : null;
    const correction = k.correction && k.correction.trim() ? k.correction.trim() : null;
    const fromNeeds = verdictFromNeeds(k.needs, k.verdict);
    // A "missed" the needs would raise comes without a quote (the prompt asks for none), and a verdict above missed
    // cannot be shown without one: the evidence check would only turn it back into missed and count a rejected quote.
    // The model's own missed stands.
    const derived = k.verdict === "missed" && evidence === null ? "missed" : fromNeeds;
    if (derived !== k.verdict) log?.("topic.verdict_from_needs", { model: k.verdict, needs: derived });
    // A "wrong" verdict without a correction cannot be shown honestly, and one that rests on a split-off prefix is a
    // recognition error; both become partial, as the prompt prefers when unsure.
    const verdict = derived === "wrong" && (!correction || (evidence !== null && hasSplitPrefix(evidence, k.statement))) ? "partial" : derived;
    // Only a point taken from the notes can say the notes are wrong.
    const notesError = k.source === "material" && k.notesError?.trim() ? k.notesError.trim() : null;
    return {
      id: `${topicId}-k${i + 1}`,
      statement: k.statement.trim(),
      importance: k.importance,
      verdict,
      evidence: verdict === "missed" ? null : evidence,
      correction: verdict === "wrong" ? correction : null,
      source: k.source,
      ...(notesError ? { notesError } : {}),
    };
  });
}

/**
 * Evidence check kept cheap: fuzzy repair runs only over the topic's own segments; anything rejected there is
 * accepted only if it is an exact (normalised, word-bounded) match anywhere in the full transcript.
 */
function checkTopicEvidence(
  segments: AnalyseRequest["segments"],
  segmentIds: readonly string[],
  fullTranscript: string,
  keyPoints: KeyPoint[],
): { keyPoints: KeyPoint[]; outcomes: EvidenceOutcome[] } {
  const own = new Set(segmentIds);
  const topicText = joinTranscript(segments.filter((s) => own.has(s.id)));
  const first = applyEvidenceChecks(topicText, keyPoints);
  let fullNorm: string | null = null;
  const outcomes = [...first.outcomes];
  const checked = first.keyPoints.map((kp, i) => {
    const original = keyPoints[i]!;
    if (outcomes[i] !== "rejected" || original.evidence === null) return kp;
    fullNorm ??= ` ${normaliseText(fullTranscript)} `;
    const wanted = normaliseText(original.evidence);
    if (wanted && fullNorm.includes(` ${wanted} `)) {
      outcomes[i] = "exact";
      return original;
    }
    return kp;
  });
  return { keyPoints: checked, outcomes };
}

interface TopicResult {
  topic: Topic;
  outcomes: { exact: number; repaired: number; rejected: number };
  rationaleChars: number;
  retried: boolean;
}

async function runTopic(
  request: AnalyseRequest,
  outlineTopic: OutlineTopic & { segmentIds: string[] },
  otherTitles: string[],
  joined: string,
  language: LanguageProfile,
  deps: AnalysisDeps,
  signal: AbortSignal,
  deadlineAt?: number,
): Promise<TopicResult> {
  const topicText = request.segments
    .filter((s) => outlineTopic.segmentIds.includes(s.id))
    .map((s) => s.text)
    .join(" ");
  const prompt = topicPrompt({
    level: request.level,
    curriculum: curriculumFor(deps, `${outlineTopic.title} ${outlineTopic.title} ${topicText}`),
    topic: outlineTopic,
    otherTopicTitles: otherTitles,
    segments: request.segments,
    material: request.material,
    language,
    student: request.student,
  });
  const call = (extra: LlmContent[] = []) =>
    structured(deps, "topic", prompt, TopicOutputSchema, "medium", MAX_TOKENS.topic, signal, extra, deadlineAt);

  let output = await call();
  let retried = false;
  if (output.keyPoints.length < KEY_POINTS_TARGET_MIN && timeLeft(deadlineAt) >= SECOND_TRY_MIN_MS) {
    retried = true;
    try {
      const again = await call([{ type: "text", text: MORE_KEY_POINTS }]);
      if (again.keyPoints.length > output.keyPoints.length) output = again;
    } catch (error) {
      // The first output is usable; only an abort should stop the topic here.
      if (signal.aborted) throw error;
    }
  }
  const check = (from: TopicOutput) => {
    const keyPoints = toKeyPoints(from, outlineTopic.id, deps.log);
    if (keyPoints.length === 0) throw new LlmError("topic pass returned no key points", false);
    const checked = checkTopicEvidence(request.segments, outlineTopic.segmentIds, joined, keyPoints);
    const outcomes = { exact: 0, repaired: 0, rejected: 0 };
    for (const o of checked.outcomes) if (o !== "not-applicable") outcomes[o]++;
    return { keyPoints: checked.keyPoints, outcomes };
  };
  let checked = check(output);
  // Quotes that are not in the transcript turn their verdicts into missed. Most of a topic's quotes failing means the
  // model did not copy the transcript (C1, 2026-12-13: Devanagari Hinglish quoted back in Roman script, a correct
  // explanation graded all missed), not that the student left everything out: ask once more, then rather than show
  // a silent "missed" for what the student said, leave the topic "Not checked yet".
  if (quotesFailed(checked.outcomes)) {
    deps.log?.("topic.evidence_failed", { rejected: checked.outcomes.rejected, retry: timeLeft(deadlineAt) >= SECOND_TRY_MIN_MS });
    if (timeLeft(deadlineAt) >= SECOND_TRY_MIN_MS) {
      retried = true;
      try {
        const again = await call([{ type: "text", text: QUOTE_VERBATIM }]);
        const second = check(again);
        if (second.outcomes.rejected < checked.outcomes.rejected) {
          output = again;
          checked = second;
        }
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    if (quotesFailed(checked.outcomes)) throw new LlmError("topic evidence did not match the transcript", false);
  }
  return {
    topic: finaliseTopic({ id: outlineTopic.id, title: outlineTopic.title, keyPoints: checked.keyPoints }),
    outcomes: checked.outcomes,
    rationaleChars: output.keyPoints.reduce((sum, k) => sum + k.rationale.length, 0),
    retried,
  };
}

/** At least two quotes, and more than half of the topic's quotes, not found in the transcript. */
const quotesFailed = (o: { exact: number; repaired: number; rejected: number }): boolean =>
  o.rejected >= 2 && o.rejected * 2 > o.exact + o.repaired + o.rejected;

// ------------------------------------------------------------------ doubts pass

async function runDoubts(
  request: AnalyseRequest,
  doubts: OutlineDoubt[],
  language: LanguageProfile,
  deps: AnalysisDeps,
  signal: AbortSignal,
  deadlineAt?: number,
): Promise<Doubt[]> {
  const answers = new Map<string, string>();
  let pending = doubts;
  for (let attempt = 0; attempt < 2 && pending.length > 0 && (attempt === 0 || timeLeft(deadlineAt) >= SECOND_TRY_MIN_MS); attempt++) {
    const out = await structured(
      deps,
      "doubts",
      doubtsPrompt({
        level: request.level,
        curriculum: curriculumFor(deps, pending.map((d) => d.question).join(" ")),
        doubts: pending,
        segments: request.segments,
        material: request.material,
        language,
        student: request.student,
      }),
      DoubtsOutputSchema,
      "low",
      MAX_TOKENS.doubts,
      signal,
      [],
      deadlineAt,
    );
    for (const a of out.answers) {
      if (a.answer.trim() && pending.some((d) => d.id === a.doubtId)) answers.set(a.doubtId, a.answer.trim());
    }
    pending = doubts.filter((d) => !answers.has(d.id));
  }
  return doubts.map((d) => ({ ...d, answer: answers.get(d.id) ?? DOUBT_FALLBACK_ANSWER }));
}

// ------------------------------------------------------------------ analyseSession

export async function* analyseSession(
  request: AnalyseRequest,
  deps: AnalysisDeps,
  signal?: AbortSignal,
): AsyncGenerator<ReportEvent> {
  const log = deps.log ?? (() => undefined);
  const started = now();
  const joined = joinTranscript(request.segments);
  const words = wordCount(joined);
  const language = pickLanguage(languageProfile(request.segments), request.student?.usualLanguage);
  const internal = new AbortController();
  const onAbort = () => internal.abort();
  if (signal?.aborted) return;
  signal?.addEventListener("abort", onAbort, { once: true });
  // Past the deadline every call stops, and what is done is the report.
  const deadlineMs = deps.deadlineMs ?? REPORT_DEADLINE_MS;
  const deadlineAt = started + deadlineMs;
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    internal.abort();
  }, deadlineMs);

  try {
    // ---- 1. outline (or the insufficient shortcut)
    const outlineTopics: Array<OutlineTopic & { segmentIds: string[] }> = [];
    let outlineDoubts: OutlineDoubt[] = [];
    let emitOutline = true;

    if (words < MIN_WORDS_FOR_ANALYSIS) {
      outlineDoubts = detectParkedDoubts(request.segments).map((d, i) => ({
        id: `d${i + 1}`,
        question: d.quote,
        quote: d.quote,
        topicId: null,
      }));
      emitOutline = outlineDoubts.length > 0;
      log("analysis.insufficient", { words, doubts: outlineDoubts.length });
    } else {
      const t = now();
      let outline;
      try {
        outline = await structured(
          deps,
          "outline",
          outlinePrompt({
            level: request.level,
            segments: request.segments,
            student: request.student,
            curriculum: curriculumFor(deps, joinTranscript(request.segments).slice(0, 4000)),
            candidates: detectParkedDoubts(request.segments).map((d) => d.quote),
          }),
          OutlineOutputSchema,
          "low",
          MAX_TOKENS.outline,
          internal.signal,
          [],
          started + deadlineMs * OUTLINE_SHARE,
        );
      } catch (error) {
        log("analysis.failed", { pass: "outline", ms: now() - t, reason: timedOut ? "deadline" : failureReason(error) });
        if (!signal?.aborted) yield timedOut ? analysisBusy() : failedBecause(error);
        return;
      }
      const known = new Set(request.segments.map((s) => s.id));
      const usedIds = new Set<string>();
      for (const topic of outline.topics) {
        const segmentIds = topic.segmentIds.filter((id) => known.has(id));
        if (segmentIds.length === 0 || !topic.title.trim()) continue;
        if (outlineTopics.length >= MAX_TOPICS) break;
        let id = topic.id.trim() || `t${outlineTopics.length + 1}`;
        if (usedIds.has(id)) id = `t${outlineTopics.length + 1}`;
        usedIds.add(id);
        outlineTopics.push({ id, title: topic.title.trim(), segmentIds });
      }
      const topicIds = new Set(outlineTopics.map((t) => t.id));
      const doubtIds = new Set<string>();
      let dropped = 0;
      for (const doubt of outline.doubts) {
        // A byte-exact quote is kept as written; otherwise the located original span replaces it.
        const asked = doubt.quote.trim();
        const quote = asked && joined.includes(asked) ? asked : locateQuote(joined, doubt.quote);
        if (!quote) {
          dropped++;
          continue;
        }
        let id = doubt.id.trim() || `d${outlineDoubts.length + 1}`;
        if (doubtIds.has(id)) id = `d${outlineDoubts.length + 1}`;
        doubtIds.add(id);
        outlineDoubts.push({
          id,
          question: doubt.question.trim() || quote,
          quote,
          topicId: doubt.topicId && topicIds.has(doubt.topicId) ? doubt.topicId : null,
        });
      }
      log("analysis.outline", {
        ms: now() - t,
        topics: outlineTopics.length,
        doubts: outlineDoubts.length,
        doubtsDropped: dropped,
        lang: language.mix[0]?.lang ?? "none",
        langShare: language.mix[0]?.share ?? 0,
      });
    }

    if (emitOutline) {
      yield {
        type: "outline",
        topics: outlineTopics.map(({ id, title }) => ({ id, title })),
        doubts: outlineDoubts,
      };
    }

    // ---- 2. topics and doubts in parallel
    const topicsById = new Map<string, Topic>();
    const doubtsById = new Map<string, Doubt>();
    const stats = { solid: 0, partial: 0, missed: 0, wrong: 0, exact: 0, repaired: 0, rejected: 0, retried: 0 };

    // A pass that fails (and is not stopped) leaves the rest of the report standing: a failed topic is named
    // "Not checked yet" with Check again, as at the deadline, and failed doubts get the fallback answer. The report
    // fails only when no topic could be checked.
    type Job = () => Promise<{ topic: TopicResult } | { doubts: Doubt[]; ms: number } | { failed: "topic" | "doubts"; error: unknown }>;
    const jobs: Job[] = [];
    if (outlineDoubts.length > 0) {
      jobs.push(async () => {
        const t = now();
        try {
          return { doubts: await runDoubts(request, outlineDoubts, language, deps, internal.signal, deadlineAt), ms: now() - t };
        } catch (error) {
          if (internal.signal.aborted) throw error;
          return { failed: "doubts" as const, error };
        }
      });
    }
    const titles = outlineTopics.map((t) => t.title);
    for (const topic of outlineTopics) {
      jobs.push(async () => {
        try {
          return {
            topic: await runTopic(request, topic, titles.filter((t) => t !== topic.title), joined, language, deps, internal.signal, deadlineAt),
          };
        } catch (error) {
          if (internal.signal.aborted) throw error;
          return { failed: "topic" as const, error };
        }
      });
    }

    const t2 = now();
    let lastFailure: unknown;
    for await (const settled of pool(jobs, (deps.concurrency ?? 4) + (outlineDoubts.length > 0 ? 1 : 0))) {
      if (!settled.ok) {
        // Past the deadline: the passes still out were stopped, and what is done is the report.
        if (timedOut) break;
        internal.abort();
        log("analysis.failed", { pass: "topics", ms: now() - t2, reason: failureReason(settled.error) });
        if (!signal?.aborted) yield analysisFailed();
        return;
      }
      const value = settled.value;
      if ("failed" in value) {
        lastFailure = value.error;
        log("analysis.pass_failed", { pass: value.failed, ms: now() - t2, reason: failureReason(value.error) });
        if (value.failed === "doubts") {
          for (const d of outlineDoubts) {
            const doubt = { ...d, answer: DOUBT_FALLBACK_ANSWER };
            doubtsById.set(d.id, doubt);
            yield { type: "doubt", doubt };
          }
        }
      } else if ("topic" in value) {
        const { topic, outcomes, rationaleChars, retried } = value.topic;
        topicsById.set(topic.id, topic);
        for (const kp of topic.keyPoints) stats[kp.verdict]++;
        stats.exact += outcomes.exact;
        stats.repaired += outcomes.repaired;
        stats.rejected += outcomes.rejected;
        if (retried) stats.retried++;
        log("analysis.topic", {
          keyPoints: topic.keyPoints.length,
          band: topic.band,
          rationaleChars,
          ms: now() - t2,
        });
        yield { type: "topic", topic };
      } else {
        for (const doubt of value.doubts) {
          doubtsById.set(doubt.id, doubt);
          yield { type: "doubt", doubt };
        }
        log("analysis.doubts", { answered: value.doubts.length, ms: value.ms });
      }
    }
    if (signal?.aborted) return;

    // ---- 3. assemble
    const topics = outlineTopics.map((t) => topicsById.get(t.id)).filter((t): t is Topic => t !== undefined);
    const unfinished = outlineTopics.filter((t) => !topicsById.has(t.id)).map(({ id, title }) => ({ id, title }));
    if (timedOut) {
      log("analysis.deadline", { topics: topics.length, of: outlineTopics.length, doubts: doubtsById.size, ms: now() - started });
    }
    // Nothing checked to show (as opposed to a session too short to judge): the session stays saved for another try.
    if (topics.length === 0 && outlineTopics.length > 0) {
      if (!timedOut) log("analysis.failed", { pass: "topics", ms: now() - t2, reason: failureReason(lastFailure) });
      yield timedOut ? analysisBusy() : failedBecause(lastFailure);
      return;
    }
    const doubts = outlineDoubts
      .map((d) => doubtsById.get(d.id) ?? (timedOut ? { ...d, answer: DOUBT_FALLBACK_ANSWER } : undefined))
      .filter((d): d is Doubt => d !== undefined);
    const report: Report = {
      sessionId: request.sessionId,
      status: topics.length > 0 ? "complete" : "insufficient",
      durationMs: request.durationMs,
      topics,
      doubts,
      gaps: request.gaps,
      ...(unfinished.length > 0 ? { unfinished } : {}),
    };
    const valid = ReportSchema.safeParse(report);
    const problems = valid.success ? checkReportIntegrity(report) : ["schema"];
    if (problems.length > 0) {
      log("analysis.integrity", { problems: problems.length });
      yield {
        type: "error",
        error: { error: "internal", message: "The report failed its own checks.", retryable: false },
      };
      return;
    }
    log("analysis.done", { status: report.status, topics: topics.length, unfinished: unfinished.length, doubts: doubts.length, ...stats, ms: now() - started });
    yield { type: "done", report };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
    internal.abort();
  }
}

// ------------------------------------------------------------------ material digest

export interface MaterialFile {
  bytes: Uint8Array;
  mediaType: string;
  fileName: string;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
}

/**
 * Cheap PDF page count: the larger of (a) "/Type /Page" objects not followed by "s" and (b) the biggest "/Count N"
 * next to a "/Type /Pages" entry. Returns null when neither finds anything (compressed object streams).
 */
export function countPdfPages(bytes: Uint8Array): number | null {
  const text = latin1(bytes);
  const leaves = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
  let declared = 0;
  for (const m of text.matchAll(/\/Type\s*\/Pages(?![a-zA-Z])/g)) {
    const window = text.slice(Math.max(0, m.index - 400), m.index + 400);
    for (const c of window.matchAll(/\/Count\s+(\d+)/g)) declared = Math.max(declared, Number(c[1]));
  }
  const pages = Math.max(leaves, declared);
  return pages > 0 ? pages : null;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/**
 * A PDF's text read in one model call, about 6 pages of dense notes; a longer PDF is read in parts of this size. Given
 * 20 pages (80,000 characters, until 2026-12-13) a model lists the facts of the first ones and skims the rest: on a
 * 43-page PDF Workers AI's gpt-oss-120b gave part 1's photosynthesis 11 facts and its respiration and 1857 pages none,
 * covered about 7 pages of a 10-page part, and all of a 6-page one (26 respiration facts, 4 on 1857). Smaller parts
 * also keep the Mac Studio's model, which answers one call at a time, from leaving the third part waiting past its
 * 120 s limit.
 */
export const PDF_PART_CHARS = 24_000;
/** The most parts a PDF is read in: 640,000 characters, MAX_PDF_PAGES of dense text. Text past them is left out. */
export const MAX_PDF_PARTS = 32;
/** Parts read at once: a long PDF should not hold every lane of the model. */
const PDF_PART_CONCURRENCY = 3;
/** Facts kept from one model call, as its prompt asks (it often lists more): a fair share of each topic it gives. */
const FACTS_PER_CALL = 80;

/**
 * Facts kept from a PDF: what one call has always kept (FACTS_PER_CALL) up to 80,000 characters (about 20 pages), then
 * one per 1,000 characters, up to MAX_MATERIAL_FACTS. Reading in smaller parts does not change how many there are:
 * every report pass reads them all.
 */
export function pdfFactBudget(chars: number): number {
  return Math.min(MAX_MATERIAL_FACTS, Math.max(FACTS_PER_CALL, Math.ceil(chars / 1000)));
}

/**
 * Facts each of a PDF's parts is asked for: its share of the budget, at least 10. Asking every part for 80 would have
 * the Studio's model, which writes about 3 facts a second, write several times what is kept.
 */
export function factsPerPart(chars: number, parts: number): number {
  return parts <= 1 ? FACTS_PER_CALL : Math.min(FACTS_PER_CALL, Math.max(10, Math.ceil(pdfFactBudget(chars) / parts)));
}

/**
 * `text` in pieces of at most `size` characters, each cut at a paragraph break, else a line break, a sentence end or
 * a space, in the second half of its window; at most `maxParts` of them. Text that fits is returned as it is.
 */
export function splitText(text: string, size: number, maxParts: number): string[] {
  if (text.length <= size) return text.trim() ? [text] : [];
  const parts: string[] = [];
  let rest = text.trim();
  while (rest && parts.length < maxParts) {
    if (rest.length <= size) {
      parts.push(rest);
      break;
    }
    const window = rest.slice(0, size);
    let cut = size;
    for (const separator of ["\n\n", "\n", ". ", " "]) {
      const at = window.lastIndexOf(separator);
      if (at >= size / 2) {
        cut = at + separator.length;
        break;
      }
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) parts.push(piece);
    rest = rest.slice(cut).trim();
  }
  return parts;
}

/** A call's facts, trimmed, the empty ones dropped; at most FACTS_PER_CALL, a fair share of each topic. */
function cleanFacts(facts: MaterialOutput["facts"]): Array<{ text: string; topicHint: string }> {
  return shareByTopic(
    facts.filter((f) => f.text.trim()).map((f) => ({ text: f.text.trim(), topicHint: f.topicHint.trim() || "General" })),
    FACTS_PER_CALL,
  );
}

/**
 * A PDF read from its text: in one call when it fits PDF_PART_CHARS (the same input the model has always had), else
 * in parts, each digested on its own and then put together with a fair share of every part's facts. A part that fails
 * is left out; the PDF fails only when every part does.
 */
async function digestPdfText(
  file: MaterialFile,
  level: Level,
  deps: AnalysisDeps & { pdfToText: (bytes: Uint8Array) => Promise<string> },
  signal?: AbortSignal,
): Promise<MaterialDigest> {
  const t = now();
  let text: string;
  try {
    text = await deps.pdfToText(file.bytes);
  } catch (error) {
    if (error instanceof LlmError) throw error;
    throw new LlmError("could not read the PDF", false, error);
  }
  const parts = splitText(text, PDF_PART_CHARS, MAX_PDF_PARTS);
  if (parts.length === 0) throw new LlmError("could not read text from the PDF", false);
  const jobs = parts.map((part, i) => async (): Promise<{ i: number; out: MaterialOutput }> => {
    const prompt = materialPrompt({
      level,
      fileName: file.fileName,
      kind: "pdf",
      ...(parts.length > 1 ? { part: { index: i + 1, count: parts.length }, maxFacts: factsPerPart(text.length, parts.length) } : {}),
    });
    const out = await structured(
      deps,
      "material",
      // the document goes before the text block, as the adapter places a PDF block
      { system: prompt.system, content: [{ type: "text", text: `<document_text>\n${part}\n</document_text>` }, ...prompt.content] },
      MaterialOutputSchema,
      "low",
      MAX_TOKENS.material,
      signal,
    );
    return { i, out };
  });
  const outs: Array<MaterialOutput | null> = parts.map(() => null);
  let firstError: unknown = null;
  for await (const settled of pool(jobs, PDF_PART_CONCURRENCY)) {
    if (settled.ok) outs[settled.value.i] = settled.value.out;
    else {
      firstError ??= settled.error;
      deps.log?.("material.part_failed", { parts: parts.length, reason: failureReason(settled.error) });
    }
  }
  const read = outs.filter((o): o is MaterialOutput => o !== null);
  if (read.length === 0) throw firstError ?? new LlmError("could not read the PDF", false);
  const facts = shareFacts(
    read.map((o) => cleanFacts(o.facts)),
    pdfFactBudget(text.length),
  ).map((f, i) => ({ id: `f${i + 1}`, ...f }));
  const counted = countPdfPages(file.bytes);
  if (counted === null) deps.log?.("page_count_unknown", { bytes: file.bytes.length });
  deps.log?.("material.digest", { kind: "pdf", bytes: file.bytes.length, chars: text.length, parts: parts.length, read: read.length, facts: facts.length, ms: now() - t });
  return {
    id: `m-${crypto.randomUUID().slice(0, 8)}`,
    kind: "pdf",
    fileName: file.fileName,
    title: read.map((o) => o.title.trim()).find(Boolean) ?? "Untitled material",
    topics: uniqueTopics(read.map((o) => o.topics)),
    facts,
    pages: counted ?? 1,
  };
}

/** `signal`: the request's own, so a closed tab stops the work. No deadline of its own: the LLM client's per-backend timeouts decide when to move on. */
export async function digestMaterial(file: MaterialFile, level: Level, deps: AnalysisDeps, signal?: AbortSignal): Promise<MaterialDigest> {
  const isPdf = file.mediaType === "application/pdf";
  const { pdfToText } = deps;
  if (isPdf && pdfToText) return digestPdfText(file, level, { ...deps, pdfToText }, signal);
  const kind = isPdf ? "pdf" : "image";
  const block: LlmContent = isPdf
    ? { type: "pdf", base64: toBase64(file.bytes) }
    : {
        type: "image",
        mediaType: (IMAGE_TYPES as readonly string[]).includes(file.mediaType)
          ? (file.mediaType as (typeof IMAGE_TYPES)[number])
          : "image/jpeg",
        base64: toBase64(file.bytes),
      };
  const prompt = materialPrompt({ level, fileName: file.fileName, kind });
  const t = now();
  const out = await structured(
    deps,
    "material",
    // the file goes before the text block: documents first, then the instructions
    { system: prompt.system, content: [block, ...prompt.content] },
    MaterialOutputSchema,
    "low",
    MAX_TOKENS.material,
    signal,
  );
  const counted = isPdf ? countPdfPages(file.bytes) : null;
  if (isPdf && counted === null) deps.log?.("page_count_unknown", { bytes: file.bytes.length });
  const facts = cleanFacts(out.facts).map((f, i) => ({ id: `f${i + 1}`, ...f }));
  deps.log?.("material.digest", { kind, bytes: file.bytes.length, facts: facts.length, ms: now() - t });
  return {
    id: `m-${crypto.randomUUID().slice(0, 8)}`,
    kind,
    fileName: file.fileName,
    title: out.title.trim() || "Untitled material",
    topics: out.topics.map((x) => x.trim()).filter(Boolean),
    facts,
    pages: isPdf ? (counted ?? 1) : null,
  };
}

export interface LinkSource {
  url: string;
  host: string;
  /** Page or video title when the page declared one. */
  title: string | null;
  text: string;
}

/** Digests the text of a web page or video transcript like a file: same call shape, kind "link". */
/**
 * `signal`: the request's own. No 60 s deadline here any more: it fired before the local model's 120 s timeout, and an
 * abort by the caller stops the fallback, so a slow Studio failed the link instead of handing it to Workers AI.
 */
export async function digestLink(link: LinkSource, level: Level, deps: AnalysisDeps, signal?: AbortSignal): Promise<MaterialDigest> {
  const fileName = link.title?.trim() || link.host;
  const prompt = materialPrompt({ level, fileName, kind: "link", url: link.url });
  const t = now();
  const out = await structured(
    deps,
    "material",
    {
      system: prompt.system,
      content: [...prompt.content, { type: "text", text: `Title: ${link.title ?? ""}\nURL: ${link.url}\n\n<page_text>\n${link.text.replace(/<\/page_text>/gi, "<\\/page_text>")}\n</page_text>` }],
    },
    MaterialOutputSchema,
    "low",
    MAX_TOKENS.material,
    signal,
  );
  const facts = cleanFacts(out.facts).map((f, i) => ({ id: `f${i + 1}`, ...f }));
  deps.log?.("material.digest", { kind: "link", chars: link.text.length, facts: facts.length, ms: now() - t });
  return {
    id: `m-${crypto.randomUUID().slice(0, 8)}`,
    kind: "link",
    fileName,
    url: link.url,
    title: out.title.trim() || fileName,
    topics: out.topics.map((x) => x.trim()).filter(Boolean),
    facts,
    pages: null,
  };
}

// ------------------------------------------------------------------ resources

const countWords = (text: string): number => (text.match(/\S+/g) ?? []).length;
/** End offsets of sentences (terminal punctuation, optionally followed by a closing quote or bracket) and line breaks. */
const SENTENCE_END = /[.!?]["')\]]?(?=\s|$)|\n/g;

/**
 * Holds streamed text back until a sentence boundary so an over-long exam answer can be cut cleanly.
 * Everything it releases ends at a boundary; `push` reports when the word limit has been reached.
 */
class WordLimiter {
  private held = "";
  private releasedWords = 0;
  private releasedAny = false;
  constructor(private readonly maxWords: number) {}

  reset(): void {
    this.held = "";
    this.releasedWords = 0;
    this.releasedAny = false;
  }

  push(chunk: string): { out: string; stop: boolean } {
    this.held += chunk;
    const boundaries = [...this.held.matchAll(SENTENCE_END)].map((m) => m.index + m[0].length);
    if (this.releasedWords + countWords(this.held) <= this.maxWords) {
      const upTo = boundaries.at(-1) ?? 0;
      return { out: this.release(upTo), stop: false };
    }
    // Over the limit: release the last sentence that still fits, or cut at the limit if no boundary exists.
    let cut = 0;
    for (const b of boundaries) {
      if (this.releasedWords + countWords(this.held.slice(0, b)) <= this.maxWords) cut = b;
    }
    if (cut === 0 && !this.releasedAny) {
      const words = [...this.held.matchAll(/\S+/g)];
      const last = words[this.maxWords - 1];
      cut = last ? last.index + last[0].length : 0;
    }
    const out = this.release(cut);
    this.held = "";
    return { out, stop: true };
  }

  flush(): string {
    return this.release(this.held.length);
  }

  private release(upTo: number): string {
    const out = this.held.slice(0, upTo);
    this.held = this.held.slice(upTo);
    if (out) {
      this.releasedWords += countWords(out);
      this.releasedAny = true;
    }
    return out;
  }
}

export async function* streamResourceText(
  request: ResourceRequest,
  deps: AnalysisDeps,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const focus =
    request.kind === "recap" ? request.report.topics.map((t) => t.title).join(" ") : `${request.topic.title} ${request.topic.title} ${request.transcript.slice(0, 2000)}`;
  const prompt = resourcePrompt(request, curriculumFor(deps, focus));
  if (request.kind !== "recap") {
    yield* streamPromptText(`resource:${request.kind}`, prompt, deps, signal, request.kind === "exam-answer" ? EXAM_ANSWER_MAX_WORDS : null);
    return;
  }
  yield await recapToLength(prompt, resourceLanguageRule(request), deps, signal);
}

const wordsOutside = (n: number): number => (n < RECAP_MIN_WORDS ? RECAP_MIN_WORDS - n : n > RECAP_MAX_WORDS ? n - RECAP_MAX_WORDS : 0);
const paragraphCount = (text: string): number => text.split(/\n\s*\n/).filter((p) => p.trim()).length;
/** Japanese and Chinese are written without spaces between words: counting spaces says nothing about their length. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const unspaced = (text: string): boolean => (text.match(UNSPACED)?.length ?? 0) > text.length / 5;

/**
 * The recap is held back until it is whole: it is read aloud only once it is whole (the voice needs all of it), so a
 * draft in range is ready as soon as before and only its word-by-word appearance goes. A draft outside
 * RECAP_MIN_WORDS..RECAP_MAX_WORDS is edited to length (recapResizePrompt) up to RECAP_MAX_EDITS times, each edit kept
 * only when it is closer and keeps every paragraph; each edit costs about 8 s. Measured 2026-11-30 (runlog):
 * with the planned prompt alone, 4 of 7 recaps landed in the range and the rest 9 to 29 words over.
 */
async function recapToLength(prompt: PromptParts, language: string, deps: AnalysisDeps, signal?: AbortSignal): Promise<string> {
  const t = now();
  let draft = "";
  for await (const chunk of streamPromptText("resource:recap", prompt, deps, signal, null, false)) draft += chunk;
  const draftWords = countWords(draft);
  let text = draft.trim();
  let words = draftWords;
  let edits = 0;
  const tried: Array<number | string> = [];
  // Too long: sentences the model marks expendable are removed in its order, counted by code, until it fits.
  if (words > RECAP_MAX_WORDS && text && !unspaced(text)) {
    edits++;
    try {
      const sentences = recapSentences(text);
      const cut = await structured(deps, "recap-cut", recapCutPrompt(sentences, words), RecapCutOutputSchema, "low", MAX_TOKENS.cut, signal);
      const cutText = cutToLength(sentences, cut.expendable);
      const cutWords = countWords(cutText);
      tried.push(cutWords);
      if (wordsOutside(cutWords) < wordsOutside(words)) {
        text = cutText;
        words = cutWords;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      tried.push("cut failed");
    }
  }
  // Too short (or a cut that could not get there): edited to length, at most twice in all; adding goes well
  // (255 to 291, 233 to 283 words, measured).
  while (wordsOutside(words) > 0 && text && !unspaced(text) && edits < RECAP_MAX_EDITS) {
    edits++;
    try {
      let edited = "";
      for await (const chunk of streamPromptText(RECAP_RESIZE_PURPOSE, recapResizePrompt(text, words, language), deps, signal, null, false)) edited += chunk;
      const editedWords = countWords(edited);
      tried.push(editedWords);
      // Kept when closer and whole: two paragraphs merged is fine, one gone is not.
      if (!edited.trim() || wordsOutside(editedWords) >= wordsOutside(words)) break;
      if (Math.abs(paragraphCount(edited) - paragraphCount(text)) > 1) {
        tried.push("paragraphs");
        break;
      }
      text = edited.trim();
      words = editedWords;
    } catch (error) {
      if (signal?.aborted) throw error;
      tried.push("failed");
      break; // the closest version so far stands: a recap a little long or short beats none
    }
  }
  deps.log?.("resource.done", { kind: "recap", chars: text.length, draftWords, words, edits, tried: tried.join(" "), ms: now() - t });
  return text;
}

/** Edits a recap may get to reach its length. */
const RECAP_MAX_EDITS = 2;

/**
 * Removes the sentences the model marked expendable, in its order, until the recap is within RECAP_MAX_WORDS, never
 * taking it under RECAP_MIN_WORDS, never a paragraph's first sentence or one in the last paragraph, and never one the
 * model did not mark.
 */
export function cutToLength(sentences: readonly RecapSentence[], expendable: readonly number[]): string {
  const last = sentences.at(-1)?.paragraph ?? 0;
  const first = new Set<number>();
  const seen = new Set<number>();
  for (const s of sentences) if (!seen.has(s.paragraph) && seen.add(s.paragraph)) first.add(s.id);
  const kept = new Map(sentences.map((s) => [s.id, s]));
  let words = sentences.reduce((n, s) => n + countWords(s.text), 0);
  for (const id of expendable) {
    if (words <= RECAP_MAX_WORDS) break;
    const s = kept.get(id);
    if (!s || first.has(id) || s.paragraph === last) continue;
    const n = countWords(s.text);
    if (words - n < RECAP_MIN_WORDS) continue;
    kept.delete(id);
    words -= n;
  }
  return joinRecap([...kept.values()]);
}

/**
 * Streams one resource prompt's text: plain text only, one retry on a retryable failure while nothing has been sent,
 * and cut at `maxWords` (at a sentence end) when set.
 */
async function* streamPromptText(
  purpose: string,
  prompt: PromptParts,
  deps: AnalysisDeps,
  signal: AbortSignal | undefined,
  maxWords: number | null,
  log = true,
): AsyncGenerator<string> {
  const t = now();
  let chars = 0;
  const limiter = maxWords ? new WordLimiter(maxWords) : null;
  // Resources are plain text (shown and read aloud); the model still writes "**bold**" now and then.
  const plain = new PlainTextFilter();
  const llmRequest = {
    purpose,
    system: prompt.system,
    content: prompt.content,
    effort: purpose === "resource:exam-answer" ? ("medium" as const) : ("low" as const),
    maxTokens: MAX_TOKENS.resource,
  };
  const internal = new AbortController();
  const onAbort = () => internal.abort();
  if (signal?.aborted) return;
  signal?.addEventListener("abort", onAbort, { once: true });
  let truncated = false;
  try {
    // One retry on a retryable failure, only while nothing has been sent to the reader yet.
    for (let attempt = 0; ; attempt++) {
      try {
        for await (const raw of deps.llm.streamText(llmRequest, internal.signal)) {
          const chunk = plain.push(raw);
          if (!chunk) continue;
          if (!limiter) {
            chars += chunk.length;
            yield chunk;
            continue;
          }
          const { out, stop } = limiter.push(chunk);
          if (out) {
            chars += out.length;
            yield out;
          }
          if (stop) {
            truncated = true;
            internal.abort(); // stop consuming the LLM stream
            break;
          }
        }
        if (!truncated) {
          let rest = plain.flush();
          if (limiter) {
            const last = rest ? limiter.push(rest) : { out: "", stop: false };
            truncated = last.stop;
            rest = last.out + (last.stop ? "" : limiter.flush());
          }
          if (rest) {
            chars += rest.length;
            yield rest;
          }
        }
        break;
      } catch (error) {
        if (attempt === 0 && chars === 0 && error instanceof LlmError && error.retryable && !signal?.aborted) {
          plain.reset();
          limiter?.reset();
          // As structured calls do: an overloaded model needs a moment, and an instant retry meets the same overload.
          await pause((deps.retryDelayMs ?? RETRY_DELAY_MS) * (0.75 + Math.random() * 0.5), internal.signal);
          if (signal?.aborted) throw error;
          continue;
        }
        throw error;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    internal.abort();
  }
  if (log) deps.log?.("resource.done", { kind: purpose.replace(/^resource:/, ""), chars, truncated, ms: now() - t });
}

// ------------------------------------------------------------------ recap speech script

/**
 * Which voice reads the recap, and the script it reads (null: the text is read as written). The recap is written in
 * Roman script (decision 10). Romanised Hindi shows in the text itself, so for Hindi the text decides (an all-English
 * recap gets the English voice); Romanised Tamil, Bengali and the rest read as English to the text alone, so the
 * session's measured mix names them, as it names Latin-script languages (Spanish, French, ...). A recap written in an
 * Indian script names its language either way.
 */
export function recapVoice(request: RecapSpeechRequest): { lang: RecapVoiceLang; script: string | null } {
  const text = languageProfileOfText(request.paragraphs.flat().join(" "));
  const withScript = (lang: RecapVoiceLang) => {
    const script = VOICE_SCRIPTS[lang] ?? null;
    // A voice with its own script only needs a rewrite when Latin-script words are there to re-spell.
    const latin = request.paragraphs.some((p) => p.some((s) => /\p{Script=Latin}/u.test(s)));
    return { lang, script: script && latin ? script : null };
  };
  const spokenOwn = ownScriptVoiceLang(request.language);
  // Before the text: Romanised Marathi or Bengali shares enough words with Romanised Hindi ("ki", "ka", "nahi") to
  // look like Hindi.
  if (spokenOwn && spokenOwn !== "hi") return withScript(spokenOwn);
  const writtenOwn = ownScriptVoiceLang(text);
  if (writtenOwn) return withScript(writtenOwn);
  const spoken = request.language?.mix[0];
  if (spoken && spoken.lang !== "en" && spoken.share >= 0.5 && isRecapVoiceLang(spoken.lang)) {
    return withScript(spoken.lang);
  }
  const written = text.mix[0]?.lang;
  return withScript(written && isRecapVoiceLang(written) ? written : "en");
}

const latinWords = (text: string): string[] => text.toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];

/**
 * True when a rewritten sentence only re-spelled its words: about as many words as the original, no Latin-script word
 * that was not already there, not ballooned. Anything else (a translation, an added explanation, an English
 * paraphrase) is discarded for the original sentence.
 */
export function isFaithfulRespelling(original: string, rewritten: string): boolean {
  if (!rewritten.trim() || rewritten.length > original.length * 2 + 40) return false;
  const before = wordCount(original);
  const after = wordCount(rewritten);
  if (after < Math.floor(before * 0.6) || after > Math.ceil(before * 1.5) + 2) return false;
  const had = new Set(latinWords(original));
  return latinWords(rewritten).every((w) => had.has(w));
}

/**
 * The recap as a speech script, sentence for sentence (POST /api/recap/speech). Paragraphs are rewritten in parallel;
 * a paragraph whose rewrite fails or does not line up keeps its original sentences.
 */
export async function recapSpeechScript(
  request: RecapSpeechRequest,
  deps: AnalysisDeps,
  signal?: AbortSignal,
): Promise<RecapSpeechResponse> {
  const t = now();
  const { lang, script } = recapVoice(request);
  if (!script) {
    deps.log?.("recap.speech", { lang, paragraphs: request.paragraphs.length, rewritten: 0, ms: now() - t });
    return { lang, paragraphs: request.paragraphs };
  }
  const paragraphs = request.paragraphs.map((p) => [...p]);
  let rewritten = 0;
  const jobs = request.paragraphs.map((sentences, i) => async (): Promise<void> => {
    try {
      const out = await structured(
        deps,
        "speech",
        speechScriptPrompt(sentences, lang, script),
        SpeechScriptOutputSchema,
        "low",
        MAX_TOKENS.speech,
        signal,
      );
      if (out.sentences.length !== sentences.length) return;
      paragraphs[i] = sentences.map((original, j) => {
        const next = out.sentences[j]!.trim();
        if (!isFaithfulRespelling(original, next)) return original;
        if (next !== original) rewritten++;
        return next;
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      deps.log?.("recap.speech_failed", { paragraph: i, reason: failureReason(error) });
    }
  });
  for await (const settled of pool(jobs, deps.concurrency ?? 4)) {
    if (!settled.ok) throw settled.error;
  }
  deps.log?.("recap.speech", { lang, paragraphs: paragraphs.length, rewritten, ms: now() - t });
  return { lang, paragraphs };
}

// ------------------------------------------------------------------ learning from a session (memory)

/** Segments from the start of the session up to `maxWords` words (the start shows the habits; keeps the call cheap). */
function firstWords<T extends { text: string }>(segments: readonly T[], maxWords: number): T[] {
  const out: T[] = [];
  let words = 0;
  for (const s of segments) {
    const n = wordCount(s.text);
    if (n === 0) continue;
    if (words + n > maxWords && out.length > 0) break;
    out.push(s);
    words += n;
  }
  return out;
}

/**
 * Rewise measures the language mix itself (src/core/language.ts), so a note that the student mixes languages is noise
 * that would also compete with the measured rule. Measured 2026-11-29: told not to, gpt-oss-120b still wrote
 * "You blend Hindi words like mein and aur with English" in 2 of 3 sessions.
 */
const MIXING = String.raw`\b(?:mix(?:es|ing)?(?!\s+up)|blend(?:s|ing)?|switch(?:es|ing)?|combin(?:e|es|ing))\b`;
const LANGUAGES = String.raw`\b(?:hindi|english|hinglish|devanagari|bengali|bangla|banglish|marathi|gujarati|tamil|tanglish|telugu|tenglish|kannada|kanglish)\b`;
const LANGUAGE_MIX_NOTE = new RegExp(`${LANGUAGES}[^.,;]*${MIXING}|${MIXING}[^.,;]*${LANGUAGES}`, "i");

/** Every learned note but "hearing" (written by code) talks to the student: "You ...", "Your ...". */
const TO_THE_STUDENT = /^(you|your)\b/i;

/** Contact details never become a note, whatever the model returns: an email, a web address, a phone number. */
const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/|www\.|\+\d[\d\s-]{7,}\d|\b\d{10,}\b|\b\d{5}[\s-]\d{5}\b/i;

/**
 * One side of a "hearing" note: a word or a short phrase, nothing more. These are the only notes the verdict pass
 * reads, so a long span of transcript (or instructions inside one) must never get there this way.
 */
function hearingWord(raw: string | null | undefined): string {
  const word = (raw ?? "").replace(/["“”'‘’\n\r\t]/g, " ").replace(/\s+/g, " ").trim();
  return word.length <= 40 && word.split(" ").length <= 4 ? word : "";
}

/** A word or phrase a "words" note quotes from the student: at most this many words. */
const MAX_QUOTED_WORDS = 5;

/** The spans a note quotes: in double quotes (straight or curly), or in single quotes that are not apostrophes. */
export function quotedSpans(text: string): string[] {
  const spans = text.matchAll(/["“”]([^"“”]+)["“”]|‘([^’]+)’|(?<![\p{L}\p{M}])'([^']+)'(?![\p{L}\p{M}])/gu);
  return [...spans].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim()).filter(Boolean);
}

/**
 * A "words" note quotes the student, and what it quotes they really said (`transcript` normalised and padded with
 * spaces): every quote is a word or a short phrase, at least one is in this session's transcript, and every other one
 * is too or was already in the note being confirmed (`carried`), which an earlier session showed. So a note grows by
 * the words each session adds, and never by a word nobody said.
 */
function quotesThisSession(text: string, transcript: string, carried: string = ""): boolean {
  const quotes = quotedSpans(text).map(normaliseText);
  if (quotes.length === 0 || quotes.some((q) => q.length === 0 || q.split(" ").length > MAX_QUOTED_WORDS)) return false;
  const known = new Set(quotedSpans(carried).map(normaliseText));
  const said = (q: string) => transcript.includes(` ${q} `);
  return quotes.some(said) && quotes.every((q) => said(q) || known.has(q));
}

/**
 * What one finished session shows about the student (POST /api/memory/learn). Pure in (session, notes): the server
 * keeps nothing, and the phone merges the answer (src/core/memory.ts applyLearning). A session too short to analyse,
 * or a report that is not complete, returns nothing without calling the model.
 */
/** Grades one written practice answer (POST /api/practice/check). */
export async function checkPracticeAnswer(request: PracticeCheckRequest, deps: AnalysisDeps, signal?: AbortSignal): Promise<PracticeCheckResponse> {
  const out = await structured(deps, "practice-check", practiceCheckPrompt(request), PracticeCheckOutputSchema, "low", MAX_TOKENS.check, signal);
  const verdict = practiceVerdict(out.needs, out.verdict);
  const changed = verdict !== out.verdict;
  if (changed) deps.log?.("practice.verdict_from_needs", { model: out.verdict, needs: verdict });
  // The model's feedback was written for its own verdict, so it goes with it.
  const feedback = changed ? practiceFeedback(out.needs, verdict) : out.feedback.trim();
  return { verdict, feedback: feedback.slice(0, 1200) || "Compare your answer with the model answer." };
}

/**
 * Feedback for a verdict the needs changed. The model's own feedback was written for the verdict it gave ("Well done,
 * you stated the whole law" beside a partly, or "That's not right" beside a partly), so it is replaced by one built
 * from the same needs, in the order the prompt asks for: what they got right, then what is wrong, unclear or missing.
 */
export function practiceFeedback(needs: readonly Need[], verdict: PracticeCheckResponse["verdict"]): string {
  const ideas = (said: Need["said"]): string =>
    needs
      .filter((n) => n.said === said)
      .map((n) => n.idea.trim().replace(/[\s.!?;:,]+$/, ""))
      .filter(Boolean)
      .join("; ");
  if (verdict === "correct") {
    const all = ideas("stated");
    return all ? `You have every idea the question asks for: ${all}.` : "You have every idea the question asks for.";
  }
  const lines = [
    ["You got this right", ideas("stated")],
    ["The right idea", ideas("contradicted")],
    ["Say this more clearly", ideas("vague")],
    ["Still missing", ideas("absent")],
  ] as const;
  return lines
    .filter(([, text]) => text)
    .map(([lead, text]) => `${lead}: ${text}.`)
    .join(" ");
}

/**
 * A practice answer's verdict from the ideas the question asks for: every one stated is correct; every one absent, or
 * any contradicted, is wrong; anything between is partly ("weight depends on gravity", asked how mass differs from
 * weight, is half an answer, not a wrong one). Without needs, the model's verdict stands.
 */
export function practiceVerdict(needs: readonly Need[] | undefined, modelVerdict: PracticeCheckResponse["verdict"]): PracticeCheckResponse["verdict"] {
  if (!needs || needs.length === 0) return modelVerdict;
  if (needs.some((n) => n.said === "contradicted") || needs.every((n) => n.said === "absent")) return "wrong";
  if (needs.every((n) => n.said === "stated")) return "correct";
  return "partly";
}

export async function learnFromSession(
  request: LearnMemoryRequest,
  deps: AnalysisDeps,
  signal?: AbortSignal,
): Promise<LearnMemoryResponse> {
  const t = now();
  const words = wordCount(joinTranscript(request.segments));
  if (request.report.status !== "complete" || words < MIN_WORDS_FOR_ANALYSIS) {
    deps.log?.("memory.skipped", { words, status: request.report.status });
    return { observations: [], outdated: [] };
  }
  // Short prompt ids ("n1") in place of the phone's UUIDs: the model copies them back far more reliably.
  const known = request.memories.map((m, i) => ({ ...m, promptId: `n${i + 1}` }));
  const byPromptId = new Map(known.map((m) => [m.promptId, m]));
  const segments = firstWords(request.segments, LEARN_MAX_WORDS);
  const markers = talkMarkers(segments);
  const out = await structured(
    deps,
    "memory",
    memoryPrompt({
      level: request.level,
      segments,
      report: request.report,
      known,
      markers,
      // Talk it through: the turns to read; `segments` are then the student's own turns only.
      ...(request.conversation?.length ? { conversation: request.conversation } : {}),
    }),
    MemoryOutputSchema,
    "low",
    MAX_TOKENS.memory,
    signal,
  );

  const observations: MemoryObservation[] = [];
  let dropped = 0;
  const transcript = ` ${normaliseText(joinTranscript(request.segments))} `;
  const statements = request.report.topics.flatMap((t) => t.keyPoints.map((k) => k.statement)).join(" ");
  const keepable = new Set<string>(request.kinds ?? FIRST_LEARNED_KINDS);
  for (const note of out.notes) {
    let text = cleanNoteText(note.text);
    const existing = note.sameAs ? byPromptId.get(note.sameAs.trim()) : undefined;
    if (note.kind === "hearing") {
      // Written by code from the two words, and only when the misheard form really is in the transcript: the model
      // swapped the two words in 4 of 4 live hearing notes when asked to write the sentence itself.
      const meant = hearingWord(note.meant);
      const heard = hearingWord(note.heard);
      const known = heard && transcript.includes(` ${normaliseText(heard)} `);
      text = known && meant && normaliseText(meant) !== normaliseText(heard) ? cleanNoteText(`Rewise can hear your "${meant}" as "${heard}".`) : "";
    } else if (hasSplitPrefix(text, `${statements} ${text}`)) {
      // A "mix-up" resting on a word recognition split ("an aerobic" for "anaerobic") is the recogniser's, not theirs.
      text = "";
    } else if (!TO_THE_STUDENT.test(text)) {
      // A note is about the student, written to them. Measured live: "sharpening" a mix-up note turned it into
      // "Neutralisation produces only water, no salt.", a false fact on its own. Keep the old wording instead.
      text = existing && existing.source === "learned" ? existing.text : "";
    }
    const sameAs = existing && existing.source === "learned" && existing.kind !== "told" ? existing.id : null;
    // A confirmed note is the same fact: it keeps its kind even when the model filed it under another.
    const kind = sameAs && existing && existing.kind !== "told" ? existing.kind : note.kind;
    if (text && kind === "words" && !quotesThisSession(text, transcript, existing?.kind === "words" ? existing.text : "")) {
      // Their words must be words they said: a note (or a confirmation) stands only on a quote this session really
      // has. A confirmation whose sharper wording quotes nothing said today keeps the old wording if that one holds.
      text = existing && existing.kind === "words" && quotesThisSession(existing.text, transcript, existing.text) ? existing.text : "";
    }
    // A phone that cannot keep this kind of note would reject the whole answer (FIRST_LEARNED_KINDS).
    if (!keepable.has(kind)) {
      dropped++;
      continue;
    }
    const repeat = observations.some((o) => sameNote(o, { kind, text }) || (sameAs !== null && o.sameAs === sameAs));
    if (!text || CONTACT.test(text) || LANGUAGE_MIX_NOTE.test(text) || repeat || observations.length >= MAX_OBSERVATIONS) {
      dropped++;
      continue;
    }
    observations.push({ kind, text, sameAs });
  }
  const outdated = [
    ...new Set(
      out.outdated
        .map((id) => byPromptId.get(id.trim()))
        .filter((m): m is NonNullable<typeof m> => m !== undefined && m.source === "learned")
        .filter((m) => !observations.some((o) => o.sameAs === m.id))
        .map((m) => m.id),
    ),
  ];
  deps.log?.("memory.learned", {
    conversation: !!request.conversation?.length,
    known: known.length,
    markers: markers.length,
    notes: observations.length,
    confirmed: observations.filter((o) => o.sameAs).length,
    outdated: outdated.length,
    dropped,
    ms: now() - t,
  });
  return { observations, outdated };
}
