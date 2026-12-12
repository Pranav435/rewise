/**
 * Talk it through (decision 32): one tutor turn, streamed as whole sentences ready for a voice (POST /api/tutor).
 * Platform neutral, like pipeline.ts. Logging: counts and timings only, never what anyone said.
 *
 * Latency is the point. The reply is streamed from the model and cut into sentences as each completes; each sentence's
 * speech script (the same words written in the voice's own script, as for the recap: Hindi and its English terms in
 * Devanagari) is started at once, in parallel, so the first sentence can be read aloud while the rest is still being
 * written. Sentences are sent in order. A speech script that is slow, fails or does not only re-spell falls back to the
 * shown text (the phone then reads that sentence with its own voice).
 */
import type { TutorEvent, TutorRequest } from "@shared/api";
import { TALK_MAX_REPLY_WORDS } from "@shared/config";
import { MIN_PROFILE_WORDS, type LanguageProfile, type RecapVoiceLang } from "@shared/language";
import { LlmError } from "@shared/llm";
import { blendProfiles, languageProfileOfText, pickLanguage } from "../../core/language";
import { PlainTextFilter } from "../../core/plain-text";
import { SentenceStream, countWords } from "../../core/sentences";
import { curriculumFor, failureReason, isFaithfulRespelling, pause, recapVoice, RETRY_DELAY_MS, type AnalysisDeps } from "./pipeline";
import { SPEECH_LINE_PURPOSE, speechLinePrompt, TUTOR_PURPOSE, tutorPrompt } from "./prompts";

/** Classified words the student has said in the conversation by which its mix alone decides the reply's. */
export const TALK_LANGUAGE_FULL_WORDS = 30;
/** Model tokens for one reply (reasoning included; a reply is at most TALK_MAX_REPLY_WORDS words). */
const TUTOR_MAX_TOKENS = 2_000;
/** A speech line is one sentence; this leaves room for the model's reasoning. */
const SPEECH_MAX_TOKENS = 1_500;
/** A speech script slower than this is skipped: the sentence is read as shown rather than late. */
export const TUTOR_SPEECH_TIMEOUT_MS = 8_000;
/** Speech scripts written at once. */
const SPEECH_CONCURRENCY = 3;

const now = (): number => Date.now();

/**
 * The mix the reply is written in: how the student is talking in this conversation, more so the more they have said
 * (all of it from TALK_LANGUAGE_FULL_WORDS words on), over how they spoke in the session (or usually, when the session
 * was too short to tell).
 */
export function tutorLanguage(request: Pick<TutorRequest, "language" | "talkLanguage" | "transcript" | "student">): LanguageProfile {
  const session = pickLanguage(request.language ?? languageProfileOfText(request.transcript), request.student?.usualLanguage);
  const talk = request.talkLanguage;
  if (!talk || talk.mix.length === 0 || talk.words === 0) return session;
  if (session.words < MIN_PROFILE_WORDS || session.mix.length === 0) return talk;
  return blendProfiles(talk, session, talk.words / TALK_LANGUAGE_FULL_WORDS);
}

/** At most `n` holders at once. */
function slots(n: number): () => Promise<() => void> {
  let free = n;
  const waiting: Array<() => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  return () =>
    new Promise((resolve) => {
      if (free > 0) {
        free--;
        resolve(release);
      } else waiting.push(() => resolve(release));
    });
}

interface Spoken {
  text: string;
  speech: string;
}

const LATIN = /\p{Script=Latin}/u;

/** The Unicode script each own-script voice reads (VOICE_SCRIPTS names them for people). */
const VOICE_SCRIPT_RE: Readonly<Record<string, RegExp>> = {
  hi: /\p{Script=Devanagari}/u,
  mr: /\p{Script=Devanagari}/u,
  bn: /\p{Script=Bengali}/u,
  gu: /\p{Script=Gujarati}/u,
  kn: /\p{Script=Kannada}/u,
  ml: /\p{Script=Malayalam}/u,
  ta: /\p{Script=Tamil}/u,
  te: /\p{Script=Telugu}/u,
  ur: /\p{Script=Arabic}/u,
};

/**
 * True when every letter of `text` is in the voice's own script. Measured 2026-12-12: a re-spelling slipped Thai
 * letters into a Devanagari word ("ग्रีน"), which the Latin-letter check alone lets through and the voice garbles.
 */
export function inVoiceScript(text: string, lang: string): boolean {
  const re = VOICE_SCRIPT_RE[lang];
  if (!re) return true;
  return (text.match(/\p{L}/gu) ?? []).every((ch) => re.test(ch));
}

/** The model's line, without a label or quotation marks around it it was told not to add. */
function cleanLine(raw: string): string {
  const line = raw.split(/\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return line.replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/gu, "").trim();
}

/** One sentence's speech line for the voice; never rejects (the shown text stands in). */
async function speechFor(
  text: string,
  voice: { lang: RecapVoiceLang; script: string | null },
  deps: AnalysisDeps,
  signal: AbortSignal,
  acquire: () => Promise<() => void>,
): Promise<Spoken> {
  if (!voice.script || !LATIN.test(text)) return { text, speech: text };
  const release = await acquire();
  try {
    if (signal.aborted) return { text, speech: text };
    const prompt = speechLinePrompt(text, voice.lang, voice.script);
    let raw = "";
    const request = { purpose: SPEECH_LINE_PURPOSE, system: prompt.system, content: prompt.content, effort: "low" as const, maxTokens: SPEECH_MAX_TOKENS };
    for await (const delta of deps.llm.streamText(request, AbortSignal.any([signal, AbortSignal.timeout(TUTOR_SPEECH_TIMEOUT_MS)]))) {
      raw += delta;
      if (raw.length > text.length * 4 + 200) break; // not a re-spelling any more
    }
    const line = cleanLine(raw);
    return { text, speech: line && isFaithfulRespelling(text, line) && inVoiceScript(line, voice.lang) ? line : text };
  } catch {
    return { text, speech: text };
  } finally {
    release();
  }
}

const failed = (retryable: boolean): TutorEvent => ({
  type: "error",
  error: { error: "analysis_failed", message: "Rewise couldn't answer just now. Try again.", retryable },
});

/**
 * One tutor turn: `voice` (the language of the voice that should read it, decided from the first sentence and the
 * reply's mix, as for the recap), then each sentence as soon as it and its speech script are ready, in order, then
 * `done`; or `error` when nothing could be said. A reply that breaks off after its first sentence ends with `done`:
 * what was said stands. The model gets one retry, only before anything was sent.
 */
export async function* streamTutorTurn(request: TutorRequest, deps: AnalysisDeps, signal?: AbortSignal): AsyncGenerator<TutorEvent> {
  const t = now();
  const opening = request.turns.length === 0;
  const language = tutorLanguage(request);
  const last = request.turns.at(-1)?.text ?? "";
  const focus = `${request.report.topics.map((x) => x.title).join(" ")} ${last.slice(0, 1000)}`;
  const prompt = tutorPrompt(request, language, curriculumFor(deps, focus));

  // Aborted when the reader leaves (the student cut in, closed the sheet, or the connection dropped).
  const internal = new AbortController();
  const onAbort = () => internal.abort();
  if (signal?.aborted) internal.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });

  const acquire = slots(SPEECH_CONCURRENCY);
  const ready: Array<Promise<Spoken>> = [];
  // A holder, not a `let`: it is set inside `add`, and TypeScript does not see closure writes when narrowing.
  const chosen: { voice: { lang: RecapVoiceLang; script: string | null } | null } = { voice: null };
  let words = 0;
  let ended = false;
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  /** Queues a sentence; false once the reply is long enough (the rest is dropped). */
  const add = (sentence: string): boolean => {
    const n = countWords(sentence);
    if (n === 0) return true;
    if (ready.length > 0 && words + n > TALK_MAX_REPLY_WORDS) return false;
    words += n;
    chosen.voice ??= recapVoice({ paragraphs: [[sentence]], language });
    ready.push(speechFor(sentence, chosen.voice, deps, internal.signal, acquire));
    notify();
    return true;
  };

  const produce = async (): Promise<void> => {
    const llmRequest = { purpose: TUTOR_PURPOSE, system: prompt.system, content: prompt.content, effort: "low" as const, maxTokens: TUTOR_MAX_TOKENS };
    try {
      for (let attempt = 0; ; attempt++) {
        const split = new SentenceStream();
        const plain = new PlainTextFilter();
        try {
          // Once a sentence would go past the limit, nothing after it is said either: never a short one after a long one
          // that was dropped.
          const take = (sentences: string[]): boolean => sentences.every((s) => add(s));
          let open = true;
          for await (const raw of deps.llm.streamText(llmRequest, internal.signal)) {
            open = take(split.push(plain.push(raw)));
            if (!open) break; // long enough: stop reading the model
          }
          if (open) take([...split.push(plain.flush()), ...split.flush()]);
          return;
        } catch (error) {
          const again = attempt === 0 && ready.length === 0 && !internal.signal.aborted && error instanceof LlmError && error.retryable;
          if (!again) throw error;
          await pause(deps.retryDelayMs ?? RETRY_DELAY_MS, internal.signal);
        }
      }
    } catch (error) {
      if (!internal.signal.aborted) failure = error;
    } finally {
      ended = true;
      notify();
    }
  };

  void produce();
  let sent = 0;
  try {
    for (;;) {
      if (sent < ready.length) {
        const s = await ready[sent]!;
        if (sent === 0) yield { type: "voice", lang: chosen.voice?.lang ?? "en" };
        sent++;
        yield { type: "sentence", text: s.text, speech: s.speech };
        continue;
      }
      if (ended) break;
      await new Promise<void>((resolve) => (wake = resolve));
    }
    if (sent === 0) {
      if (internal.signal.aborted) return;
      deps.log?.("tutor.failed", { opening, reason: failure ? failureReason(failure) : "empty", ms: now() - t });
      yield failed(failure instanceof LlmError ? failure.retryable : true);
      return;
    }
    deps.log?.("tutor.done", {
      opening,
      turns: request.turns.length,
      sentences: sent,
      words,
      lang: chosen.voice?.lang ?? "en",
      broke: failure !== null,
      ms: now() - t,
    });
    yield { type: "done" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    internal.abort(); // the reader is gone or done: stop the model and any speech script still running
  }
}
