import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  API_ROUTES,
  AnalyseRequestSchema,
  MaterialLinkRequestSchema,
  RecapAudioRequestSchema,
  RecapSpeechRequestSchema,
  ResourceRequestSchema,
  type ApiError,
  type ConfigResponse,
  type MaterialResponse,
  type ReportEvent,
  type SpeechTokenResponse,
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
import { DEEPGRAM_LIVE_PARAMS } from "@shared/speech";
import { joinTranscript } from "@shared/segment";
import {
  analyseSession,
  countPdfPages,
  digestLink,
  digestMaterial,
  recapSpeechScript,
  streamResourceText,
  type AnalysisDeps,
} from "./analysis/pipeline";
import type { Env } from "./env";
import { resolveLlm } from "./llm/select";
import { LINK_REFUSED_MESSAGE, LinkError, parseSafeUrl, readLink, type LinkText } from "./link";
import { LINK_FETCH_TIMEOUT_MS } from "@shared/material";
import { VoiceError, isAzureRegion, synthesize, type AzureVoiceConfig } from "./voice/azure";

export interface AppOptions {
  /** Injected in tests (Deepgram grant, link reader). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Structured log sink. Counts, sizes, timings and modes only. */
  log?: (event: string, data: Record<string, number | string | boolean>) => void;
  now?: () => number;
  /** Test hook: overrides LINK_FETCH_TIMEOUT_MS. */
  linkTimeoutMs?: number;
}

const ANALYSE_BODY_LIMIT = 2 * 1024 * 1024;
const LINK_BODY_LIMIT = 8 * 1024;
const MATERIAL_BODY_LIMIT = MAX_PDF_BYTES + 512 * 1024;
const RESOURCE_BODY_LIMIT = 2 * 1024 * 1024;
const RECAP_BODY_LIMIT = 64 * 1024;
const MAX_RESOURCE_WORDS = 6000;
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

/** The recap voice's Azure settings, or null when it is not configured (the phone's own voice reads the recap). */
function azureVoice(env: Env): AzureVoiceConfig | null {
  const key = env.AZURE_SPEECH_KEY?.trim();
  const region = env.AZURE_SPEECH_REGION?.trim().toLowerCase();
  if (!key || !region || !isAzureRegion(region) || env.FORCE_MOCK === "1") return null;
  return { key, region };
}

const recapChars = (paragraphs: readonly string[][]): number => paragraphs.flat().reduce((n, s) => n + s.length, 0);

function errorBody(error: ApiError["error"], message: string, retryable: boolean): ApiError {
  return { error, message, retryable };
}

export function createApp(options: AppOptions = {}) {
  const app = new Hono<{ Bindings: Env }>();
  const log = options.log ?? defaultLog;
  const now = options.now ?? Date.now;
  // Resolve the global at call time so tests can stub it.
  const doFetch: typeof fetch = (input, init) => (options.fetch ?? globalThis.fetch)(input, init);

  const fail = (
    c: Context,
    status: 400 | 404 | 413 | 415 | 429 | 500 | 502 | 503,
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
   * Per-IP rate limit on a route that spends provider credit. Skipped in mock mode (nothing is spent) and when the
   * binding is absent (unit tests). If the limiter itself fails, the request goes through: a limiter outage must
   * not take the app down.
   */
  const rateLimit = (pick: (env: Env) => RateLimit | undefined) =>
    createMiddleware<{ Bindings: Env }>(async (c, next) => {
      const limiter = pick(c.env);
      if (limiter && c.env.FORCE_MOCK !== "1") {
        let allowed = true;
        try {
          ({ success: allowed } = await limiter.limit({ key: c.req.header("cf-connecting-ip") ?? "unknown" }));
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

  const tooLarge = (c: Context) => fail(c, 413, "too_large", "That request is too large.");
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });

  const analysisDeps = (env: Env): { deps: AnalysisDeps; mode: string } => {
    const { llm, mode } = resolveLlm(env);
    return { deps: { llm, log }, mode };
  };

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/config", (c) => {
    const { mode } = resolveLlm(c.env);
    const body: ConfigResponse = {
      speech: c.env.DEEPGRAM_API_KEY?.trim() && c.env.FORCE_MOCK !== "1" ? "live" : "mock",
      analysis: mode,
      voice: azureVoice(c.env) ? "live" : "device",
      maxSessionMs: MAX_SESSION_MS,
    };
    return c.json(body);
  });

  // ------------------------------------------------------------ speech token
  app.post("/api/speech/token", speechLimit, async (c) => {
    const key = c.env.DEEPGRAM_API_KEY?.trim();
    if (!key || c.env.FORCE_MOCK === "1") {
      return fail(c, 503, "speech_unavailable", "Live speech is not configured.");
    }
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
        url: `wss://api.deepgram.com/v1/listen?${new URLSearchParams(DEEPGRAM_LIVE_PARAMS).toString()}`,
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
    log("analyse.start", { mode, segments: request.segments.length, words, durationMs: request.durationMs });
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
      return fail(c, 413, "too_large", isPdf ? "PDFs can be up to 10 MB." : "Images can be up to 4 MB.");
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
  // No auth or rate limiting by design (open URL); a Workers rate-limiting binding (`ratelimit` in wrangler config, checked here before fetching) would go in front of this route.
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
      const digest = await digestLink({ url: url.href, host: link.host, title: link.title, text: link.text }, parsed.data.level, deps);
      log("material.link", { mode, host: link.host, bytes: link.bytes, ms: now() - started, facts: digest.facts.length });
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
    log("resource.start", { mode, kind: parsed.data.kind });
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

  app.post(API_ROUTES.recapAudio, llmLimit, requireJson, limit(RECAP_BODY_LIMIT), async (c) => {
    const voice = azureVoice(c.env);
    if (!voice) return fail(c, 503, "voice_unavailable", "No server voice is configured.");
    const parsed = RecapAudioRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "bad_request", "The request does not match the recap audio contract.");
    const chars = recapChars(parsed.data.paragraphs);
    if (chars > RECAP_MAX_CHARS) return fail(c, 413, "too_large", "That recap is too long.");
    const started = now();
    try {
      const audio = await synthesize(voice, parsed.data.lang, parsed.data.paragraphs, doFetch, c.req.raw.signal);
      log("recap.audio", { lang: parsed.data.lang, chars, bytes: audio.byteLength, ms: now() - started });
      return new Response(audio, {
        headers: {
          "content-type": "audio/mpeg",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      const status = error instanceof VoiceError ? error.status : 0;
      log("recap.audio_failed", { lang: parsed.data.lang, chars, status, ms: now() - started });
      if (status === 429) return fail(c, 429, "rate_limited", "The voice is busy. Your phone's voice will read it.", true);
      return fail(c, 502, "upstream_unavailable", "The voice could not read this. Your phone's voice will read it.", status >= 500 || status === 0);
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
