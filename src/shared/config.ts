/** Run-wide constants. Owned by the orchestrator. Change values here only. */

/**
 * Decision 15 (revised 2026-11-29: Cloudflare Workers AI replaces Gemini, whose free tier allows 20 requests a day).
 * The text model for every analysis call; AI_MODEL overrides it. Free allocation: 10,000 Neurons a day per account.
 */
export const ANALYSIS_MODEL = "@cf/openai/gpt-oss-120b";
/** Reads photos of notes (gpt-oss is text only). PDFs are converted to text with env.AI.toMarkdown instead. */
export const VISION_MODEL = "@cf/google/gemma-4-26b-a4b-it";

/**
 * The Mac Studio's model (Qwen 4 35B-A3B on MTPLX, behind the rewise-llm gateway), used for every call, photos
 * included, when LOCAL_LLM_URL and LOCAL_LLM_TOKEN are set; Workers AI is then the backup. LOCAL_LLM_MODEL overrides
 * the name. Measured 2026-12-12 on the golden evals: see docs/RUNLOG.md.
 */
export const LOCAL_MODEL = "youssofal-qwen4-35b-a3b-mtplx-optimized-speed";

/**
 * Sampling for every structured call (the report's outline, verdicts and doubts, practice checks, memory): low and
 * seeded, so the same session marked twice comes out the same (owner, 2026-12-12: "very flaky on the correct vs
 * partial vs wrong thing"). Measured that day on the Studio's model: asked three times whether one answer to "State
 * Ohm's law" was complete, its default sampling said partial, partial, complete; at 0.2 with a seed, the same reply
 * three times, in 2.6 s against 6.6 s. Not 0: Qwen's guidance warns greedy decoding can loop while reasoning. Text the
 * student reads as writing (tutor replies, resources, the recap) keeps the model's own sampling.
 */
export const STRUCTURED_TEMPERATURE = 0.2;
export const STRUCTURED_SEED = 7;

/** Decision 12: 30-minute cap, enforced by the server and auto-stopped by the client. */
export const MAX_SESSION_MS = 30 * 60 * 1000;

/**
 * Invariant 3 / insufficient rule: a transcript with fewer words than this gets an honest
 * "insufficient" report without calling the model. Word-based, not time-based: the pitch's
 * reference session (fixture 1) is 26 words, about 11 s of speech, and must get a full report.
 */
export const MIN_WORDS_FOR_ANALYSIS = 20;

/**
 * A report is ready this long after /api/analyse starts, or it ends with what is done: the topics checked so far, the
 * rest named as not checked yet, unanswered doubts with the fallback answer (src/server/analysis/pipeline.ts). Measured
 * 2026-12-12: a report takes about 32 s, 79 s at most with two sharing the Mac Studio; before this, a Studio that hung
 * cost 120 s per call and the phone gave up first.
 */
export const REPORT_DEADLINE_MS = 100_000;

/** Upper bound on transcript size accepted by /api/analyse. */
export const MAX_TRANSCRIPT_WORDS = 12_000;

/** Capture rules: audio buffered locally through drops up to this long; longer becomes a gap. */
export const RECONNECT_BUFFER_MS = 30_000;

/** Capture format pushed to the speech provider. */
export const CAPTURE_SAMPLE_RATE = 16_000;
export const CAPTURE_FRAME_MS = 100;

/**
 * Upload caps (prompt.md §6; raised 2026-12-13 from 10 MB and 20 pages). The size is bounded by the Worker's 128 MB
 * of memory: the upload is held about three times over (the form, its bytes, the converter's copy), so 25 MB leaves
 * room for a second upload in the same isolate. Long PDFs are read in parts (PDF_PART_CHARS each,
 * src/server/analysis/pipeline.ts).
 */
export const MAX_PDF_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PAGES = 150;
export const MAX_IMAGE_LONG_EDGE_PX = 2000;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Invariant 1. */
export const START_TO_CAPTURE_BUDGET_MS = 1000;

/** Doubt acknowledgement (decision 17). */
export const DOUBT_VIBRATE_MS = 30;
/** Listening paused because nothing was heard at the start: two firm buzzes, unlike a doubt's tick. */
export const NO_VOICE_VIBRATE: readonly number[] = [150, 100, 150];
/**
 * Paused to ask whether the student is speaking, with no answer and no microphone check started: after this long the
 * session ends by itself (owner, 2026-12-13). With enough said before it (MIN_WORDS_FOR_ANALYSIS) it gets a report of
 * that part; without, it is not saved.
 */
export const NO_VOICE_END_MS = 30_000;

/** Exam-ready answer limit (AC7). */
export const EXAM_ANSWER_MAX_WORDS = 200;

/** Recap voice (POST /api/recap/*): the phone splits sentences at 220 characters; this leaves headroom. */
export const RECAP_MAX_SENTENCE_CHARS = 400;
/** The two-minute recap, read aloud at about 140 words a minute (src/server/analysis/prompts.ts recapPlan). */
export const RECAP_MIN_WORDS = 260;
export const RECAP_MAX_WORDS = 300;
/** A two-minute recap is about 1,800 characters; anything far longer is not a recap. */
export const RECAP_MAX_CHARS = 6000;

/**
 * Talk it through (decision 32): a spoken conversation with Rewise about a report. Kept on the phone with its session
 * (src/shared/talk.ts); each tutor turn is one POST /api/tutor.
 */
/** One turn, student or tutor (about 300 words: a long spoken question, or a typed one). */
export const TALK_TURN_MAX_CHARS = 2000;
/** Turns kept per conversation on the phone; past this the oldest go first. */
export const TALK_MAX_STORED_TURNS = 200;
/** Turns sent with a tutor request (the newest), and at most this many words of them. */
export const TALK_MAX_TURNS_SENT = 24;
export const TALK_MAX_HISTORY_WORDS = 2500;
/** A tutor reply is cut at the last whole sentence under this (the prompt asks for 25 to 110 words). */
export const TALK_MAX_REPLY_WORDS = 140;
/** Words of the session's transcript a tutor request carries (how they speak; the report carries what they said). */
export const TALK_TRANSCRIPT_WORDS = 600;
/** Listening with nothing said for this long pauses the microphone (the speech stream costs credit while open). */
export const TALK_IDLE_PAUSE_MS = 2 * 60_000;
/** Listening for this long in one go pauses the microphone, like the session cap. */
export const TALK_MAX_LISTEN_MS = MAX_SESSION_MS;
