/**
 * Talk it through (decision 32): one tutor turn, streamed as whole sentences ready for a voice (POST /api/tutor).
 * Platform neutral, like pipeline.ts. Logging: counts and timings only, never what anyone said.
 *
 * Latency is the point. The reply is streamed from the model and cut into sentences as each completes; each sentence's
 * speech script (the same words written in the voice's own script, as for the recap: Hindi and its English terms in
 * Devanagari) is asked for as soon as the sentence is written, one at a time in order, so the first sentence's is not
 * slowed by the others' (measured 2026-12-12 on the Mac Studio's model: a speech line takes 0.7 to 1.2 s alone, 2 to
 * 3.5 s beside the reply and two other speech lines), and the first sentence can be read aloud while the rest is still
 * being written. Sentences are sent in order. A speech script that is slow, fails or does not only re-spell falls back
 * to the shown text (the phone then reads that sentence with its own voice).
 *
 * Tried and dropped the same day: the reply writing a voice line after each sentence itself. The model then planned the
 * whole reply in its reasoning first (1,000 to 5,000 characters, against 300 to 600), so its first words came later
 * (3.6 to 5.4 s, against 1.4 to 2.8 s), and its Gujarati voice lines often left the English words in Latin letters.
 *
 * Language (owner, 2026-12-12): the reply is written in the languages of this session: those the student spoke in the
 * session, in a balance that follows how they talk in the conversation, and above all how they said their newest
 * turn. When they switch partway ("if I start in English and switch partway to Hindi or whatever it should detect
 * that"), the reply switches with them. Never their usual mix from other sessions, and never a language that looks
 * like a recogniser's slip (Hindi heard as Gujarati) until it holds over their recent turns.
 */
import type { TutorEvent, TutorRequest } from "@shared/api";
import { TALK_MAX_REPLY_WORDS } from "@shared/config";
import { MIN_PROFILE_WORDS, VOICE_SCRIPTS, isRecapVoiceLang, lookalike, ownScriptVoiceLang, type LanguageProfile, type RecapVoiceLang } from "@shared/language";
import { LlmError, LlmQuotaError, QUOTA_MESSAGE } from "@shared/llm";
import { blendProfiles, languageProfileOfText, onlyLanguages } from "../../core/language";
import { PlainTextFilter } from "../../core/plain-text";
import { SentenceStream, countWords } from "../../core/sentences";
import { curriculumFor, failureReason, isFaithfulRespelling, pause, recapVoice, RETRY_DELAY_MS, type AnalysisDeps } from "./pipeline";
import { SPEECH_LINE_PURPOSE, speechLinePrompt, TUTOR_PURPOSE, tutorPrompt } from "./prompts";

/** Classified words the student has said in the conversation by which its mix alone decides the reply's. */
export const TALK_LANGUAGE_FULL_WORDS = 30;
/** A newest turn with at least this many classified words leads the reply's mix (a "haan" or "okay" does not). */
export const SWITCH_MIN_WORDS = 4;
/** A language the session did not have, making up at least this share of the newest turn, is a switch into it. */
export const SWITCH_MIN_SHARE = 0.5;
/**
 * The newest turn's weight in the reply's mix, against the rest of the conversation and the session: the reply mirrors
 * how they just spoke.
 */
export const LATEST_TURN_WEIGHT = 0.7;
/**
 * A switch from the session's Indian language into another one close to it (Hindi to Gujarati, Marathi or Bengali;
 * Tamil to Telugu or Kannada) is what a recogniser's slip looks like, so one turn is not enough: it must hold over at
 * least this many words of their recent turns, at SWITCH_MIN_SHARE of them.
 */
export const LOOKALIKE_SWITCH_WORDS = 15;

/** Classified words of `lang` in a profile. */
const wordsIn = (profile: LanguageProfile, lang: string): number => profile.words * (profile.mix.find((m) => m.lang === lang)?.share ?? 0);
/** Model tokens for one reply (reasoning included; a reply is at most TALK_MAX_REPLY_WORDS words). */
const TUTOR_MAX_TOKENS = 2_000;
/** A speech line is one sentence; this leaves room for the model's reasoning. */
const SPEECH_MAX_TOKENS = 1_500;
/**
 * A reply whose first word has not come from the Mac Studio's model by now is written by Workers AI instead (the Studio
 * is shared and was measured 2026-12-12 taking 4 to 20 s when busy, against 0.6 to 2.8 s idle; Workers AI's first word
 * came in 1.6 s). Speech lines stay on the Studio: Workers AI took 4 to 7 s for each.
 */
export const TUTOR_FIRST_WORD_MS = 4_500;
/**
 * A speech script slower than this is skipped: the sentence is read as shown (by the phone's voice) rather than late.
 * Measured on the Studio 2026-12-13: 0.9 to 1.9 s for a sentence when it is free, 18 s when it was not. At 8 s a busy
 * Studio held each sentence of a reply up for the whole wait, one after another (C4: a median 7 s and up to 15 s
 * before Rewise spoke).
 */
export const TUTOR_SPEECH_TIMEOUT_MS = 2_500;
/** Speech scripts written at once: one, so the first sentence's is never slowed by the next ones'. */
const SPEECH_CONCURRENCY = 1;

const now = (): number => Date.now();

/**
 * The mix the reply is written in (owner, 2026-12-12): the languages the student spoke in this session, balanced the
 * way they talk in this conversation, more so the more they have said (all of it from TALK_LANGUAGE_FULL_WORDS words
 * on), and led by their newest turn (LATEST_TURN_WEIGHT) when it has at least SWITCH_MIN_WORDS words.
 *  - A language the session did not have joins only when the newest turn has clearly switched into it
 *    (switchesInto: SWITCH_MIN_SHARE of that turn). One close to the session's own Indian language must also hold
 *    over their recent turns (LOOKALIKE_SWITCH_WORDS), since a recogniser's slip looks like that (Hindi heard as
 *    Gujarati). Any other language the conversation shows is left out.
 *  - A session too short to tell: the conversation's own mix, led by the newest turn.
 * Never the student's usual mix from other sessions: a student may speak a different mix in each.
 */
export function tutorLanguage(request: Pick<TutorRequest, "language" | "talkLanguage" | "latestLanguage" | "transcript" | "turns">): LanguageProfile {
  const session = request.language ?? languageProfileOfText(request.transcript);
  const talk = request.talkLanguage;
  if (!talk || talk.mix.length === 0 || talk.words === 0) return session;
  const latest = request.latestLanguage ?? latestTurnLanguage(request.turns);
  const leads = latest !== null && latest.words >= SWITCH_MIN_WORDS && latest.mix.length > 0;
  if (session.words < MIN_PROFILE_WORDS || session.mix.length === 0) return leads ? blendProfiles(latest, talk, LATEST_TURN_WEIGHT) : talk;

  const sessionLangs = session.mix.map((m) => m.lang);
  const switched = leads ? switchesInto(latest, talk, sessionLangs) : [];
  const allowed = [...sessionLangs, ...switched];
  const inSession = onlyLanguages(talk, allowed);
  const base = inSession.words === 0 ? session : blendProfiles(inSession, session, inSession.words / TALK_LANGUAGE_FULL_WORDS);
  const now = leads ? onlyLanguages(latest, allowed) : null;
  if (!now || now.words < SWITCH_MIN_WORDS) return base;
  return blendProfiles(now, base, LATEST_TURN_WEIGHT);
}

/**
 * Languages the session did not have that the student has clearly switched into: most of their newest turn. Into one
 * close to a language the session already has (a recogniser's slip looks like that), only when it also holds over
 * their recent turns.
 */
function switchesInto(latest: LanguageProfile, talk: LanguageProfile, sessionLangs: readonly string[]): string[] {
  const sessionIndian = sessionLangs.filter((l) => l !== "en");
  return latest.mix
    .filter((m) => !sessionLangs.includes(m.lang) && m.share >= SWITCH_MIN_SHARE)
    .map((m) => m.lang)
    .filter((lang) => {
      if (!sessionIndian.some((s) => lookalike(s, lang))) return true;
      const share = talk.mix.find((m) => m.lang === lang)?.share ?? 0;
      return wordsIn(talk, lang) >= LOOKALIKE_SWITCH_WORDS && share >= SWITCH_MIN_SHARE;
    });
}

/** The newest student turn's mix, read from its text (for a phone that did not send its recogniser's measure). */
function latestTurnLanguage(turns: TutorRequest["turns"]): LanguageProfile | null {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i]!.role === "student") return languageProfileOfText(turns[i]!.text);
  return null;
}

type Voice = { lang: RecapVoiceLang; script: string | null };

/**
 * The voice for a reply in `language`, chosen from the mix it is asked to be written in rather than from its first
 * sentence (which may be all English in a Hinglish reply, and so pick the English voice for Romanised Hindi after it):
 * the session's Indian language when it has one (its voice reads the English terms well once re-spelled), else its
 * main language when that is not English, else English. Null when the mix is too thin to tell: the first sentence
 * decides.
 */
export function tutorVoice(language: LanguageProfile): Voice | null {
  if (language.words < MIN_PROFILE_WORDS || language.mix.length === 0) return null;
  const top = language.mix[0];
  const lang: RecapVoiceLang = ownScriptVoiceLang(language) ?? (top && top.lang !== "en" && top.share >= 0.5 && isRecapVoiceLang(top.lang) ? top.lang : "en");
  return { lang, script: VOICE_SCRIPTS[lang] ?? null };
}

/** Scripts of the languages a reply may be written in; a language not listed here turns the check off. */
const LATIN_LANGS = new Set(["en", "es", "fr", "de", "pt", "it", "nl"]);

/**
 * The reply without letters from a script none of its languages is written in: a model slip, measured 2026-12-12 on the
 * Mac Studio's model in Gujarati replies ("似的", "上的", Bengali "ছিদ্র" inside Gujarati). Shown, they are noise; read
 * aloud, the voice stumbles on them. Unchanged when the mix has a language whose script is not known here.
 */
export function dropStrayScripts(text: string, langs: readonly string[]): string {
  if (langs.length === 0 || !langs.every((l) => LATIN_LANGS.has(l) || VOICE_SCRIPT_RE[l])) return text;
  const own = langs.flatMap((l) => (VOICE_SCRIPT_RE[l] ? [VOICE_SCRIPT_RE[l]] : []));
  const allowed = (ch: string) => !/[\p{L}\p{M}]/u.test(ch) || /[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(ch) || own.some((re) => re.test(ch));
  const kept = [...text].filter(allowed).join("");
  return kept === text ? text : kept.replace(/[ \t]{2,}/g, " ").replace(/ +([,.!?;:।])/g, "$1").trim();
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

const failed = (failure: unknown): TutorEvent =>
  failure instanceof LlmQuotaError
    ? { type: "error", error: { error: "upstream_unavailable", message: QUOTA_MESSAGE, retryable: false } }
    : {
        type: "error",
        error: { error: "analysis_failed", message: "Rewise couldn't answer just now. Try again.", retryable: failure instanceof LlmError ? failure.retryable : true },
      };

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
  const langs = language.mix.map((m) => m.lang);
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
  const chosen: { voice: Voice | null } = { voice: tutorVoice(language) };
  let words = 0;
  let ended = false;
  // Set when the reply is written by the backup model (the Studio busy, slow to start, or down): its speech scripts
  // would go there too, at 4 to 7 s each, so the sentences are read as shown instead.
  const served = { backup: false };
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  /** Queues a sentence; false once the reply is long enough (the rest is dropped). */
  const add = (raw: string): boolean => {
    const text = dropStrayScripts(raw, langs);
    const n = countWords(text);
    if (n === 0) return true;
    if (ready.length > 0 && words + n > TALK_MAX_REPLY_WORDS) return false;
    words += n;
    chosen.voice ??= recapVoice({ paragraphs: [[text]], language });
    ready.push(served.backup ? Promise.resolve({ text, speech: text }) : speechFor(text, chosen.voice, deps, internal.signal, acquire));
    notify();
    return true;
  };

  const produce = async (): Promise<void> => {
    const llmRequest = {
      purpose: TUTOR_PURPOSE,
      system: prompt.system,
      content: prompt.content,
      effort: "low" as const,
      maxTokens: TUTOR_MAX_TOKENS,
      firstWordMs: TUTOR_FIRST_WORD_MS,
      onBackup: () => {
        served.backup = true;
      },
    };
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          // Once a sentence would go past the limit, nothing after it is said either: never a short one after a long one
          // that was dropped.
          const split = new SentenceStream();
          const plain = new PlainTextFilter();
          const take = (sentences: string[]): boolean => sentences.every((x) => add(x));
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
  let firstMs = 0;
  try {
    for (;;) {
      if (sent < ready.length) {
        const s = await ready[sent]!;
        if (sent === 0) {
          firstMs = now() - t;
          yield { type: "voice", lang: chosen.voice?.lang ?? "en" };
        }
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
      yield failed(failure);
      return;
    }
    deps.log?.("tutor.done", {
      opening,
      turns: request.turns.length,
      sentences: sent,
      words,
      lang: chosen.voice?.lang ?? "en",
      broke: failure !== null,
      backup: served.backup,
      firstMs,
      ms: now() - t,
    });
    yield { type: "done" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    internal.abort(); // the reader is gone or done: stop the model and any speech script still running
  }
}
