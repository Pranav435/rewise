import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  API_ROUTES,
  AnalyseRequestSchema,
  LearnMemoryRequestSchema,
  MaterialLinkRequestSchema,
  PracticeCheckRequestSchema,
  RecapSpeechRequestSchema,
  ResourceRequestSchema,
  TutorRequestSchema,
  type ApiError,
  type ConfigResponse,
  type MaterialResponse,
  type ReportEvent,
  type SpeechTokenResponse,
  type TutorEvent,
} from "@shared/api";
import {
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  MAX_SESSION_MS,
  MAX_TRANSCRIPT_WORDS,
  RECAP_MAX_CHARS,
} from "@shared/config";
import { DEFAULT_LEVEL, LevelSchema } from "@shared/level";
import { LlmError } from "@shared/llm";
import { deepgramLiveUrl } from "@shared/speech";
import { joinTranscript } from "@shared/segment";
import {
  analyseSession,
  checkPracticeAnswer,
  countPdfPages,
  digestLink,
  digestMaterial,
  learnFromSession,
  recapSpeechScript,
  streamResourceText,
  toBase64,
  type AnalysisDeps,
  curriculumFor,
} from "./analysis/pipeline";
import type { Env } from "./env";
import { pdfBytesToMarkdown, pdfToMarkdown, resolveLlm } from "./llm/select";
import { BoardSchema, cleanLanguages, deepgramListen, languagesFromLegacy, type BoardId } from "@shared/account";
import type { Level } from "@shared/level";
import type { Syllabus } from "@shared/syllabus";
import { accountRoutes } from "./accounts/routes";
import { createD1Store, type AccountStore } from "./accounts/store";
import { createSyllabusReads, getSyllabus, type SyllabusDeps } from "./syllabus/service";
import { LINK_REFUSED_MESSAGE, LinkError, parseSafeUrl, readLink, type LinkText } from "./link";
import { LINK_FETCH_TIMEOUT_MS } from "@shared/material";
import { streamTutorTurn, tutorLanguage } from "./analysis/tutor";
import { tutorPrompt } from "./analysis/prompts";
import { LIVE_MODEL, LIVE_VOICE, LiveTokenError, liveLanguageCode, liveSetup, mintLiveToken } from "./talk/live";
import { rateLimitKey } from "./rate-limit";

export interface AppOptions {
  /** Injected in tests (Deepgram grant, link reader). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Structured log sink. Counts, sizes, timings and modes only. */
  log?: (event: string, data: Record<string, number | string | boolean>) => void;
  now?: () => number;
  /** Test hook: overrides LINK_FETCH_TIMEOUT_MS. */
  linkTimeoutMs?: number;
  /** Test hook: mock mode's simulated model latency per call (0 in unit tests; the default paces the demo). */
  fakeLlmDelayMs?: number;
  /** Account store. Default: D1 when the DB binding exists, else none (sign-in off). Tests inject an in-memory one. */
  accountStore?: AccountStore | null;
}

const ANALYSE_BODY_LIMIT = 2 * 1024 * 1024;
const LINK_BODY_LIMIT = 8 * 1024;
const MATERIAL_BODY_LIMIT = MAX_PDF_BYTES + 512 * 1024;
const MAX_PDF_MB = Math.round(MAX_PDF_BYTES / (1024 * 1024));
const MAX_IMAGE_MB = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));
const RESOURCE_BODY_LIMIT = 2 * 1024 * 1024;
const RECAP_BODY_LIMIT = 64 * 1024;
const MEMORY_BODY_LIMIT = 2 * 1024 * 1024;
const PRACTICE_CHECK_BODY_LIMIT = 32 * 1024;
const TUTOR_BODY_LIMIT = 512 * 1024;
const MAX_RESOURCE_WORDS = 6000;
const STUDIO_PROBE_MS = 3000;
const NO_STUDY_CONTENT = "That page has no study content Rewise can use. Try a photo or PDF of your notes instead.";
/** Deepgram temporary token lifetime: it only has to be valid while the socket opens (reconnects fetch a new one). */
const SPEECH_TOKEN_TTL_SECONDS = 120;
const DEEPGRAM_GRANT_URL = "https://api.deepgram.com/v1/auth/grant";

const GrantResponseSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().optional() });
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const defaultLog: NonNullable<AppOptions["log"]> = (event, data) => console.log(JSON.stringify({ event, ...data }));

function hasImageMagic(bytes: Uint8Array, mediaType: string): boolean {
  const at = (i: number, ...want: number[]) => want.every((b, j) => bytes[i + j] === b);
  switch (mediaType) {
    case "image/jpeg":
      return at(0, 0xff, 0xd8, 0xff);
    case "image/png":
      return at(0, 0x89, 0x50, 0x4e, 0x47);
    case "image/webp":
      return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
    default:
      return false;
  }
}

const recapChars = (paragraphs: readonly string[][]): number => paragraphs.flat().reduce((n, s) => n + s.length, 0);

function errorBody(error: ApiError["error"], message: string, retryable: boolean): ApiError {
  return { error, message, retryable };
}

/** The Gemini key when Talk it through runs live (src/server/talk/live.ts); null for the classic conversation. */
function liveTalkKey(env: Env): string | null {
  const key = env.GEMINI_API_KEY?.trim();
  return key && !key.startsWith("your_") && env.FORCE_MOCK !== "1" ? key : null;
}

export function createApp(options: AppOptions = {}) {
  const app = new Hono<{ Bindings: Env }>();
  // One per app, so one per Worker isolate (worker.ts creates the app once).
  const syllabusReads = createSyllabusReads();
  const log = options.log ?? defaultLog;
  const now = options.now ?? Date.now;
  // Resolve the global at call time so tests can stub it.
  const doFetch: typeof fetch = (input, init) => (options.fetch ?? globalThis.fetch)(input, init);

  const fail = (
    c: Context,
    status: 400 | 403 | 404 | 413 | 415 | 429 | 500 | 502 | 503,
    error: ApiError["error"],
    message: string,
    retryable = false,
  ) => c.json(errorBody(error, message, retryable), status);

  /** JSON routes only: browsers cannot send a cross-site application/json POST without a CORS preflight. */
  const requireJson = createMiddleware(async (c, next) => {
    const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/json") return fail(c, 415, "unsupported_media", "Send the request as application/json.");
    await next();
  });

  /**
   * Per-IP rate limit on a route that spends provider credit (an IPv6 visitor's whole /64 counts as one: rate-limit.ts). Skipped in mock mode (nothing is spent) and when the
   * binding is absent (unit tests). If the limiter itself fails, the request goes through: a limiter outage must
   * not take the app down.
   *
   * Also refuses a request another website's page sends (F4, F11): the Workers AI Neurons and the Deepgram credit are
   * for Rewise's own pages. A browser always says where a request comes from (Origin, Sec-Fetch-Site); a request
   * with neither (a script, a test) is let through, to the rate limit.
   */
  const rateLimit = (pick: (env: Env) => RateLimit | undefined) =>
    createMiddleware<{ Bindings: Env }>(async (c, next) => {
      const origin = c.req.header("origin");
      if (c.req.header("sec-fetch-site") === "cross-site" || (origin && origin !== new URL(c.req.url).origin)) {
        log("origin.blocked", { route: c.req.path });
        return fail(c, 403, "forbidden", "Cross-site requests are not allowed.");
      }
      const limiter = pick(c.env);
      if (limiter && c.env.FORCE_MOCK !== "1") {
        let allowed = true;
        try {
          ({ success: allowed } = await limiter.limit({ key: rateLimitKey(c.req.header("cf-connecting-ip")) }));
        } catch {
          log("rate_limit.error", { route: c.req.path });
        }
        if (!allowed) {
          log("rate_limit.blocked", { route: c.req.path });
          return fail(c, 429, "rate_limited", "Too many requests. Wait a minute and try again.", true);
        }
      }
      await next();
    });
  const llmLimit = rateLimit((env) => env.LLM_RATE_LIMIT);
  const speechLimit = rateLimit((env) => env.SPEECH_RATE_LIMIT);
  const practiceLimit = rateLimit((env) => env.PRACTICE_RATE_LIMIT);
  const tutorLimit = rateLimit((env) => env.TUTOR_RATE_LIMIT);

  const tooLarge = (c: Context) => fail(c, 413, "too_large", "That request is too large.");
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });

  const llmOptions = { log, ...(options.fakeLlmDelayMs === undefined ? {} : { fakeDelayMs: options.fakeLlmDelayMs }) };
  const analysisDeps = (env: Env): { deps: AnalysisDeps; mode: string } => {
    const { llm, mode } = resolveLlm(env, llmOptions);
    // Notes' PDFs are read to text here, so a long one can be digested in parts (pipeline.ts digestMaterial). The bytes
    // are an upload's own, never shared memory.
    const ai = env.AI_OFFLINE === "1" ? undefined : env.AI;
    const pdfToText = ai && mode === "live" ? { pdfToText: (bytes: Uint8Array) => pdfBytesToMarkdown(ai, bytes as Uint8Array<ArrayBuffer>) } : {};
    return { deps: { llm, log, ...pdfToText }, mode };
  };

  // ------------------------------------------------------------ accounts and syllabi
  const accountStore = (env: Env): AccountStore | null =>
    options.accountStore !== undefined ? options.accountStore : env.DB ? createD1Store(env.DB) : null;

  const syllabusDeps = (env: Env): SyllabusDeps => {
    const { llm, mode } = resolveLlm(env, llmOptions);
    const ai = env.AI;
    return {
      store: accountStore(env),
      reads: syllabusReads,
      llm,
      mode,
      fetch: doFetch,
      ...(ai && mode === "live" ? { pdfToText: (bytes: Uint8Array) => pdfToMarkdown(ai, toBase64(bytes)) } : {}),
      log,
      now,
    };
  };

  /**
   * The cached syllabus for a session's board and class. Never waits on a board's website: on a miss the session
   * goes on without it, and the cache is filled in the background for next time.
   */
  const sessionSyllabus = async (c: Context<{ Bindings: Env }>, board: BoardId, level: Level): Promise<Syllabus | null> => {
    const deps = syllabusDeps(c.env);
    try {
      const cached = await getSyllabus(board, level, deps, "cache-only");
      if (cached.status === "ready") return cached.syllabus;
      if (cached.status === "unavailable" && deps.mode === "live") {
        try {
          c.executionCtx.waitUntil(getSyllabus(board, level, deps, "warm").catch(() => undefined));
        } catch {
          // No execution context (tests): nothing to warm.
        }
      }
    } catch {
      log("syllabus.lookup_failed", { board });
    }
    return null;
  };

  app.route("/", accountRoutes({ store: (env) => accountStore(env as Env), fetch: doFetch, log, now }));

  app.get(API_ROUTES.syllabus, llmLimit, async (c) => {
    const board = BoardSchema.safeParse(c.req.query("board"));
    const level = LevelSchema.safeParse(c.req.query("level"));
    if (!board.success || !level.success) return fail(c, 400, "bad_request", "Pick a board and a class.");
    const result = await getSyllabus(board.data, level.data, syllabusDeps(c.env), "fetch");
    c.header("cache-control", "no-store");
    return c.json(result);
  });

  /**
   * `?deep=1` also asks the Mac Studio's gateway whether it is up (F5): a sleeping Studio or a dropped tunnel then shows
   * before the stage, not in the first report. The gateway's own /health, next to its /v1, within STUDIO_PROBE_MS.
   */
  app.get("/api/health", async (c) => {
    if (c.req.query("deep") !== "1") return c.json({ ok: true });
    const { mode } = resolveLlm(c.env);
    const base = c.env.LOCAL_LLM_URL?.trim();
    let studio: "up" | "down" | "not-configured" = "not-configured";
    let studioMs = 0;
    if (base && c.env.FORCE_MOCK !== "1") {
      const started = now();
      try {
        const res = await doFetch(`${base.replace(/\/+$/, "").replace(/\/v1$/, "")}/health`, { signal: AbortSignal.timeout(STUDIO_PROBE_MS) });
        studio = res.ok ? "up" : "down";
        await res.body?.cancel().catch(() => undefined);
      } catch {
        studio = "down";
      }
      studioMs = now() - started;
    }
    c.header("cache-control", "no-store");
    return c.json({ ok: true, analysis: mode, studio, studioMs, workersAi: Boolean(c.env.AI) && c.env.AI_OFFLINE !== "1" });
  });

  app.get("/api/config", (c) => {
    const { mode } = resolveLlm(c.env);
    const body: ConfigResponse = {
      speech: c.env.DEEPGRAM_API_KEY?.trim() && c.env.FORCE_MOCK !== "1" ? "live" : "mock",
      analysis: mode,
      maxSessionMs: MAX_SESSION_MS,
      talk: liveTalkKey(c.env) ? "live" : "classic",
    };
    return c.json(body);
  });

  // ------------------------------------------------------------ speech token
  app.post("/api/speech/token", speechLimit, async (c) => {
    const key = c.env.DEEPGRAM_API_KEY?.trim();
    if (!key || c.env.FORCE_MOCK === "1") {
      return fail(c, 503, "speech_unavailable", "Live speech is not configured.");
    }
    // The student's speaking language (profile or settings): a mix uses Deepgram's code-switching model.
    // The student's languages (profile or settings), as `langs=hi,ta`; a phone from before several languages sends
    // one `lang`. None, or none Rewise knows: the code-switching model, expecting every language.
    const listed = c.req.query("langs");
    const langs = listed !== undefined ? cleanLanguages(listed.split(",")) : languagesFromLegacy(c.req.query("lang"));
    const listen = deepgramListen(langs);
    try {
      const response = await doFetch(DEEPGRAM_GRANT_URL, {
        method: "POST",
        headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl_seconds: SPEECH_TOKEN_TTL_SECONDS }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        log("speech.token_failed", { status: response.status });
        return fail(c, 502, "upstream_unavailable", "Could not get a speech token.", response.status >= 500);
      }
      const grant = GrantResponseSchema.parse(await response.json());
      const ttlMs = (grant.expires_in ?? SPEECH_TOKEN_TTL_SECONDS) * 1000;
      const body: SpeechTokenResponse = {
        provider: "deepgram",
        token: grant.access_token,
        expiresAt: Math.floor(now() + ttlMs),
        url: deepgramLiveUrl(listen.language, listen.hints),
      };
      return c.json(body);
    } catch {
      log("speech.token_failed", { status: 0 });
      return fail(c, 502, "upstream_unavailable", "Could not get a speech token.", true);
    }
  });

  // ------------------------------------------------------------ analyse (NDJSON)
  app.post("/api/analyse", llmLimit, requireJson, limit(ANALYSE_BODY_LIMIT), async (c) => {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail(c, 400, "bad_request", "The request body is not valid JSON.");
    }
    const parsed = AnalyseRequestSchema.safeParse(json);
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the analyse contract.");
    const request = parsed.data;
    if (request.durationMs > MAX_SESSION_MS + 60_000) {
      return fail(c, 400, "session_too_long", "That session is longer than the 30 minute limit.");
    }
    const words = joinTranscript(request.segments).split(/\s+/).filter(Boolean).length;
    if (words > MAX_TRANSCRIPT_WORDS) return fail(c, 413, "too_large", "That transcript is too long to analyse.");

    const { deps, mode } = analysisDeps(c.env);
    if (request.curriculum) deps.syllabus = await sessionSyllabus(c, request.curriculum.board, request.level);
    log("analyse.start", {
      mode,
      segments: request.segments.length,
      words,
      durationMs: request.durationMs,
      syllabus: !!deps.syllabus,
    });
    const encoder = new TextEncoder();
    const abort = new AbortController();
    const events = analyseSession(request, deps, AbortSignal.any([c.req.raw.signal, abort.signal]));
    const line = (event: ReportEvent) => encoder.encode(`${JSON.stringify(event)}\n`);
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await events.next();
          if (next.done) controller.close();
          else controller.enqueue(line(next.value));
        } catch {
          controller.enqueue(line({ type: "error", error: errorBody("internal", "The analysis stopped unexpectedly.", true) }));
          controller.close();
        }
      },
      async cancel() {
        abort.abort();
        await events.return(undefined);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // ------------------------------------------------------------ material (multipart)
  app.post("/api/material", llmLimit, limit(MATERIAL_BODY_LIMIT), async (c) => {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return fail(c, 400, "bad_request", "Send the file as multipart form data.");
    }
    const file = form.get("file");
    if (file === null || typeof file === "string") return fail(c, 400, "bad_request", "Attach one file as `file`.");
    const levelRaw = form.get("level");
    const level = LevelSchema.safeParse(levelRaw ?? DEFAULT_LEVEL);
    if (!level.success) return fail(c, 400, "bad_request", "Unknown level.");

    const mediaType = file.type.split(";")[0]!.trim().toLowerCase();
    const isPdf = mediaType === "application/pdf";
    if (!isPdf && !IMAGE_TYPES.has(mediaType)) {
      return fail(c, 415, "unsupported_media", "Upload a PDF, JPEG, PNG or WebP file.");
    }
    if (file.size === 0) return fail(c, 400, "bad_request", "That file is empty.");
    if (file.size > (isPdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES)) {
      return fail(c, 413, "too_large", isPdf ? `PDFs can be up to ${MAX_PDF_MB} MB.` : `Images can be up to ${MAX_IMAGE_MB} MB.`);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isPdf) {
      const header = String.fromCharCode(...bytes.subarray(0, 5));
      if (header !== "%PDF-") return fail(c, 415, "unsupported_media", "That file is not a valid PDF.");
      if ((countPdfPages(bytes) ?? 1) > MAX_PDF_PAGES) {
        return fail(c, 413, "too_large", `PDFs can have up to ${MAX_PDF_PAGES} pages.`);
      }
    }
    if (!isPdf && !hasImageMagic(bytes, mediaType)) {
      return fail(c, 415, "unsupported_media", "That file does not look like the image type it claims to be.");
    }
    const { deps, mode } = analysisDeps(c.env);
    try {
      const digest = await digestMaterial(
        { bytes, mediaType, fileName: file.name || (isPdf ? "material.pdf" : "material") },
        level.data,
        deps,
        c.req.raw.signal,
      );
      log("material.done", { mode, bytes: bytes.length, facts: digest.facts.length });
      const body: MaterialResponse = { digest };
      return c.json(body);
    } catch (error) {
      const retryable = error instanceof LlmError ? error.retryable : false;
      log("material.failed", { mode, retryable });
      return fail(c, 502, "analysis_failed", "Could not read that file. Try again.", retryable);
    }
  });

  // ------------------------------------------------------------ material from a link (P1)
  // Open to any URL that passes parseSafeUrl, behind the LLM routes' rate limit (llmLimit).
  app.post(API_ROUTES.materialLink, llmLimit, requireJson, limit(LINK_BODY_LIMIT), async (c) => {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail(c, 400, "bad_request", "The request body is not valid JSON.");
    }
    const parsed = MaterialLinkRequestSchema.safeParse(json);
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the link contract.");
    const url = parseSafeUrl(parsed.data.url);
    if (!url) return fail(c, 400, "bad_request", LINK_REFUSED_MESSAGE);

    const { deps, mode } = analysisDeps(c.env);
    const started = now();
    try {
      // Mock mode never touches the network: the fake LLM digests a stand-in text.
      const link: LinkText =
        mode === "mock"
          ? { kind: "page", host: url.hostname, title: null, text: `Demo page at ${url.hostname}.`, bytes: 0 }
          : await readLink(url, {
              fetch: doFetch,
              signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(options.linkTimeoutMs ?? LINK_FETCH_TIMEOUT_MS)]),
            });
      const digest = await digestLink({ url: url.href, host: link.host, title: link.title, text: link.text }, parsed.data.level, deps, c.req.raw.signal);
      log("material.link", { mode, host: link.host, bytes: link.bytes, ms: now() - started, facts: digest.facts.length });
      // A page with nothing to study (a home page, a menu of links, example.com) would sit on the session as empty notes
      // (C6, 2026-12-13).
      if (digest.facts.length === 0) return fail(c, 415, "unsupported_media", NO_STUDY_CONTENT);
      const body: MaterialResponse = { digest };
      return c.json(body);
    } catch (error) {
      if (error instanceof LinkError) {
        log("material.link_failed", { mode, host: url.hostname, status: error.status, ms: now() - started });
        return fail(c, error.status, error.code, error.message, error.retryable);
      }
      const retryable = error instanceof LlmError ? error.retryable : false;
      log("material.link_failed", { mode, host: url.hostname, status: 502, ms: now() - started });
      return fail(c, 502, "analysis_failed", "Could not read that link. Try again.", retryable);
    }
  });

  // ------------------------------------------------------------ resource (text/plain stream)
  app.post("/api/resource", llmLimit, requireJson, limit(RESOURCE_BODY_LIMIT), async (c) => {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail(c, 400, "bad_request", "The request body is not valid JSON.");
    }
    const parsed = ResourceRequestSchema.safeParse(json);
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the resource contract.");
    if (parsed.data.transcript.split(/\s+/).filter(Boolean).length > MAX_RESOURCE_WORDS) {
      return fail(c, 413, "too_large", "That transcript is too long.");
    }
    const { deps, mode } = analysisDeps(c.env);
    if (parsed.data.curriculum) deps.syllabus = await sessionSyllabus(c, parsed.data.curriculum.board, parsed.data.level);
    log("resource.start", { mode, kind: parsed.data.kind, syllabus: !!deps.syllabus });
    const abort = new AbortController();
    const iterator = streamResourceText(parsed.data, deps, AbortSignal.any([c.req.raw.signal, abort.signal]))[
      Symbol.asyncIterator
    ]();
    let first: IteratorResult<string>;
    try {
      do first = await iterator.next();
      while (!first.done && first.value === "");
    } catch (error) {
      const retryable = error instanceof LlmError ? error.retryable : false;
      abort.abort();
      return fail(c, 502, "analysis_failed", "Could not write that. Try again.", retryable);
    }
    if (first.done) {
      abort.abort();
      return fail(c, 502, "analysis_failed", "Could not write that. Try again.", true);
    }
    const encoder = new TextEncoder();
    let pending: IteratorResult<string> | null = first;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = pending ?? (await iterator.next());
          pending = null;
          if (next.done) controller.close();
          else controller.enqueue(encoder.encode(next.value));
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() {
        abort.abort();
        await iterator.return?.(undefined);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // ------------------------------------------------------------ recap voice
  const readJson = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  app.post(API_ROUTES.recapSpeech, llmLimit, requireJson, limit(RECAP_BODY_LIMIT), async (c) => {
    const parsed = RecapSpeechRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the recap speech contract.");
    if (recapChars(parsed.data.paragraphs) > RECAP_MAX_CHARS) return fail(c, 413, "too_large", "That recap is too long.");
    const { deps, mode } = analysisDeps(c.env);
    try {
      return c.json(await recapSpeechScript(parsed.data, deps, c.req.raw.signal));
    } catch (error) {
      const retryable = error instanceof LlmError ? error.retryable : true;
      log("recap.speech_failed", { mode, retryable });
      return fail(c, 502, "analysis_failed", "Could not prepare the recap for reading aloud.", retryable);
    }
  });

  // ------------------------------------------------------------ practice: check one written answer
  app.post(API_ROUTES.practiceCheck, practiceLimit, requireJson, limit(PRACTICE_CHECK_BODY_LIMIT), async (c) => {
    const parsed = PracticeCheckRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the practice check contract.");
    const { deps, mode } = analysisDeps(c.env);
    try {
      return c.json(await checkPracticeAnswer(parsed.data, deps, c.req.raw.signal));
    } catch (error) {
      const retryable = error instanceof LlmError ? error.retryable : true;
      log("practice.check_failed", { mode, retryable });
      return fail(c, 502, "analysis_failed", "Could not check that answer. Try again.", retryable);
    }
  });

  // ------------------------------------------------------------ memory: what a session shows about the student
  // Stateless: the phone sends its notes and keeps the answer (src/shared/memory.ts). A signed-in route could later
  // load the account's notes itself and call the same learnFromSession.
  app.post(API_ROUTES.memoryLearn, llmLimit, requireJson, limit(MEMORY_BODY_LIMIT), async (c) => {
    const parsed = LearnMemoryRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the memory contract.");
    const words = joinTranscript(parsed.data.segments).split(/\s+/).filter(Boolean).length;
    if (words > MAX_TRANSCRIPT_WORDS) return fail(c, 413, "too_large", "That transcript is too long.");
    const { deps, mode } = analysisDeps(c.env);
    try {
      return c.json(await learnFromSession(parsed.data, deps, c.req.raw.signal));
    } catch (error) {
      const retryable = error instanceof LlmError ? error.retryable : true;
      log("memory.failed", { mode, retryable });
      return fail(c, 502, "analysis_failed", "Could not learn from that session.", retryable);
    }
  });

  // ------------------------------------------------------------ Talk it through: one tutor turn (NDJSON)
  // Stateless: the phone sends the conversation so far with the report and what Rewise knows about the student.
  app.post(API_ROUTES.tutor, tutorLimit, requireJson, limit(TUTOR_BODY_LIMIT), async (c) => {
    const parsed = TutorRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the tutor contract.");
    const request = parsed.data;
    const last = request.turns.at(-1);
    if (last && last.role !== "student") return fail(c, 400, "bad_request", "A tutor turn answers the student's last turn.");
    if (request.transcript.split(/\s+/).filter(Boolean).length > MAX_RESOURCE_WORDS) {
      return fail(c, 413, "too_large", "That transcript is too long.");
    }
    const { deps, mode } = analysisDeps(c.env);
    if (request.curriculum) deps.syllabus = await sessionSyllabus(c, request.curriculum.board, request.level);
    log("tutor.start", { mode, turns: request.turns.length, memory: !!request.student, syllabus: !!deps.syllabus });
    const encoder = new TextEncoder();
    const abort = new AbortController();
    const events = streamTutorTurn(request, deps, AbortSignal.any([c.req.raw.signal, abort.signal]));
    const line = (event: TutorEvent) => encoder.encode(`${JSON.stringify(event)}\n`);
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await events.next();
          if (next.done) controller.close();
          else controller.enqueue(line(next.value));
        } catch {
          controller.enqueue(line({ type: "error", error: errorBody("internal", "Rewise stopped answering unexpectedly.", true) }));
          controller.close();
        }
      },
      async cancel() {
        abort.abort();
        await events.return(undefined);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // ------------------------------------------------------------ Talk it through: a live voice conversation
  // Stateless like the tutor route: the phone sends the conversation so far; the answer is a token for one Gemini Live
  // session whose setup (model, voice, the tutor's instructions) is locked here (src/server/talk/live.ts).
  app.post(API_ROUTES.talkLive, tutorLimit, requireJson, limit(TUTOR_BODY_LIMIT), async (c) => {
    const key = liveTalkKey(c.env);
    if (!key) return fail(c, 503, "not_configured", "Live voice is not set up.");
    const parsed = TutorRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the tutor contract.");
    const request = parsed.data;
    if (request.transcript.split(/\s+/).filter(Boolean).length > MAX_RESOURCE_WORDS) {
      return fail(c, 413, "too_large", "That transcript is too long.");
    }
    const { deps } = analysisDeps(c.env);
    if (request.curriculum) deps.syllabus = await sessionSyllabus(c, request.curriculum.board, request.level);
    const language = tutorLanguage(request);
    const last = request.turns.at(-1)?.text ?? "";
    const focus = `${request.report.topics.map((x) => x.title).join(" ")} ${last.slice(0, 1000)}`;
    const prompt = tutorPrompt(request, language, curriculumFor(deps, focus), true);
    const instruction = [prompt.system, ...prompt.content.flatMap((p) => (p.type === "text" ? [p.text] : []))].join("\n\n");
    const model = c.env.GEMINI_LIVE_MODEL?.trim() || LIVE_MODEL;
    const voice = c.env.GEMINI_LIVE_VOICE?.trim() || LIVE_VOICE;
    const languageCode = liveLanguageCode(language);
    const started = now();
    try {
      const body = await mintLiveToken(doFetch, key, liveSetup({ model, voice, languageCode, instruction }), started);
      log("talk.live_token", { turns: request.turns.length, memory: !!request.student, syllabus: !!deps.syllabus, languageCode, ms: now() - started });
      c.header("cache-control", "no-store");
      return c.json(body);
    } catch (e) {
      const status = e instanceof LiveTokenError ? e.status : 0;
      log("talk.live_token_failed", { status });
      if (status === 429) return fail(c, 429, "rate_limited", "Rewise's voice is busy right now. Try again in a minute.", true);
      return fail(c, 502, "upstream_unavailable", "Could not start the live voice.", true);
    }
  });

  // ------------------------------------------------------------ fallthrough
  app.all("/api/*", (c) => fail(c, 404, "bad_request", "No such API route."));

  app.onError((error, c) => {
    log("server.error", { name: error.name });
    return fail(c, 500, "internal", "Something went wrong.", true);
  });

  return app;
}
