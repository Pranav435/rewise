/**
 * Typed client for the Worker API (contract: src/shared/api.ts). Every response is validated
 * with the shared schemas. Failures surface as `ApiRequestError`, which is ApiError-shaped
 * ({ error, message, retryable }): network failures and 5xx are retryable.
 */
import type { SpeakingLanguage } from "@shared/account";
import {
  API_ROUTES,
  ApiErrorSchema,
  ConfigResponseSchema,
  LearnMemoryResponseSchema,
  MaterialResponseSchema,
  PracticeCheckResponseSchema,
  RecapSpeechResponseSchema,
  ReportEventSchema,
  SpeechTokenResponseSchema,
  TutorEventSchema,
  type AnalyseRequest,
  type ConfigResponse,
  type LearnMemoryRequest,
  type LearnMemoryResponse,
  type PracticeCheckRequest,
  type PracticeCheckResponse,
  type RecapSpeechRequest,
  type RecapSpeechResponse,
  type ReportEvent,
  type ResourceRequest,
  type SpeechTokenResponse,
  type TutorEvent,
  type TutorRequest,
  type LiveTalkResponse,
  LiveTalkResponseSchema,
} from "@shared/api";
import type { Level } from "@shared/level";
import type { MaterialDigest } from "@shared/material";
import { ApiRequestError } from "./errors";
import { prepareMaterialFile } from "./material-file";

export interface ApiClient {
  getConfig(signal?: AbortSignal): Promise<ConfigResponse>;
  /** `language`: the student's speaking language (settings); absent = the mixed Hindi-English model. */
  /** `languages`: the student's (src/shared/account.ts); none, Rewise listens for all of them. */
  mintSpeechToken(languages?: readonly SpeakingLanguage[]): Promise<SpeechTokenResponse>;
  analyse(request: AnalyseRequest, signal?: AbortSignal): AsyncIterable<ReportEvent>;
  uploadMaterial(file: File, sessionId: string, level: Level): Promise<MaterialDigest>;
  attachLinkMaterial(url: string, sessionId: string, level: Level): Promise<MaterialDigest>;
  streamResource(request: ResourceRequest, signal?: AbortSignal): AsyncIterable<string>;
  /** The recap as a speech script (in the voice's script: Hindi in Devanagari, Tamil in Tamil script, ...) and the voice's language. */
  recapSpeech(request: RecapSpeechRequest, signal?: AbortSignal): Promise<RecapSpeechResponse>;
  /** Grades one written practice answer against its model answer. */
  checkPractice(request: PracticeCheckRequest, signal?: AbortSignal): Promise<PracticeCheckResponse>;
  /** What a finished session shows about the student (memory); the phone merges the answer into its notes. */
  learnMemory(request: LearnMemoryRequest, signal?: AbortSignal): Promise<LearnMemoryResponse>;
  /** One tutor turn of Talk it through: `voice`, then each sentence as it is ready, then `done` (or `error`). */
  tutor(request: TutorRequest, signal?: AbortSignal): AsyncIterable<TutorEvent>;
  /** A token for one live voice conversation (Gemini Live); null when the server has no live voice set up. */
  talkLive(request: TutorRequest, signal?: AbortSignal): Promise<LiveTalkResponse | null>;
}

const OFFLINE_MESSAGE = "You seem to be offline. Your session is saved and will be analysed when you are back online.";
const OFFLINE = "You seem to be offline. Try again when you're connected.";
const TOO_SLOW = "The connection is too slow right now. Try again.";
const TUTOR_DROPPED = "The connection dropped while Rewise was answering. Try again.";

/**
 * How long a request may go without a byte before it fails (retryable), so nothing on screen waits forever on a
 * connection that stalls instead of failing (weak mobile data, captive Wi-Fi). A speech token is one quick call to
 * Deepgram; anything a model writes can take a while, since the local model gets 120 s before Workers AI takes over
 * (src/server/llm/select.ts); notes upload up to 25 MB first (MAX_PDF_BYTES: about 200 s at 1 Mbit/s), and nothing comes back until they
 * are read (a long PDF in parts, a minute or two more). The report has its own idle limit (engine.ts).
 */
export const REQUEST_IDLE_MS = { token: 8_000, model: 180_000, upload: 600_000 } as const;

/** Aborts on the caller's signal, or after `idleMs` with no progress (`touch` on each byte received). */
interface Watch {
  signal: AbortSignal | undefined;
  timedOut(): boolean;
  touch(): void;
  done(): void;
}

function watch(idleMs: number | undefined, outer: AbortSignal | null | undefined): Watch {
  if (idleMs === undefined) return { signal: outer ?? undefined, timedOut: () => false, touch: () => undefined, done: () => undefined };
  const abort = new AbortController();
  let fired = false;
  const fire = () => {
    fired = true;
    abort.abort();
  };
  // Timers, not AbortSignal.timeout or AbortSignal.any: those need iOS 16 and 17.4.
  let timer = setTimeout(fire, idleMs);
  const onOuter = () => abort.abort();
  if (outer?.aborted) abort.abort();
  else outer?.addEventListener("abort", onOuter, { once: true });
  return {
    signal: abort.signal,
    timedOut: () => fired,
    touch() {
      if (fired) return;
      clearTimeout(timer);
      timer = setTimeout(fire, idleMs);
    },
    done() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

const tooSlow = () => new ApiRequestError("upstream_unavailable", TOO_SLOW, true);

export function createApiClient(fetchImpl: typeof fetch = (...a) => fetch(...a), base = ""): ApiClient {
  /** `w` bounds the request; the caller ends it with `w.done()` once the body is read. */
  const call = async (path: string, init: RequestInit, w: Watch = watch(undefined, init.signal), offline = OFFLINE): Promise<Response> => {
    let res: Response;
    try {
      res = await fetchImpl(base + path, { ...init, signal: w.signal });
    } catch (e) {
      if (w.timedOut()) throw tooSlow();
      if (init.signal?.aborted) throw e;
      throw new ApiRequestError("upstream_unavailable", offline, true);
    }
    w.touch();
    if (!res.ok) throw await errorFromResponse(res);
    return res;
  };

  const json = async <T>(
    path: string,
    init: RequestInit,
    schema: { parse(v: unknown): T },
    idleMs?: number,
  ): Promise<T> => {
    const w = watch(idleMs, init.signal);
    try {
      const res = await call(path, init, w);
      let body: unknown;
      try {
        body = await res.json();
      } catch (e) {
        if (w.timedOut()) throw tooSlow();
        if (init.signal?.aborted) throw e;
        throw new ApiRequestError("internal", "The server sent a response we could not read.", true);
      }
      try {
        return schema.parse(body);
      } catch {
        throw new ApiRequestError("internal", "The server sent a response we could not read.", true);
      }
    } finally {
      w.done();
    }
  };

  const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  return {
    getConfig: (signal) => json(API_ROUTES.config, { signal }, ConfigResponseSchema),
    mintSpeechToken: (languages) =>
      json(
        `${API_ROUTES.speechToken}${languages?.length ? `?langs=${languages.map(encodeURIComponent).join(",")}` : ""}`,
        { method: "POST" },
        SpeechTokenResponseSchema,
        REQUEST_IDLE_MS.token,
      ),

    async *analyse(request, signal) {
      const res = await call(API_ROUTES.analyse, post(request, signal), undefined, OFFLINE_MESSAGE);
      let terminal = false;
      for await (const line of readLines(res, watch(undefined, signal), OFFLINE_MESSAGE)) {
        let parsed: ReportEvent;
        try {
          parsed = ReportEventSchema.parse(JSON.parse(line));
        } catch {
          throw new ApiRequestError("analysis_failed", "The report stream was malformed.", true);
        }
        if (parsed.type === "done" || parsed.type === "error") terminal = true;
        yield parsed;
        if (terminal) return;
      }
      if (!terminal) throw new ApiRequestError("analysis_failed", "The report stream ended early.", true);
    },

    async uploadMaterial(file, sessionId, level) {
      const prepared = await prepareMaterialFile(file);
      const form = new FormData();
      form.set("file", prepared, prepared.name);
      form.set("sessionId", sessionId);
      form.set("level", level);
      const { digest } = await json(API_ROUTES.material, { method: "POST", body: form }, MaterialResponseSchema, REQUEST_IDLE_MS.upload);
      return digest;
    },

    async attachLinkMaterial(url, sessionId, level) {
      const { digest } = await json(API_ROUTES.materialLink, post({ url, sessionId, level }), MaterialResponseSchema, REQUEST_IDLE_MS.model);
      return digest;
    },

    recapSpeech: (request, signal) => json(API_ROUTES.recapSpeech, post(request, signal), RecapSpeechResponseSchema, REQUEST_IDLE_MS.model),
    checkPractice: (request, signal) => json(API_ROUTES.practiceCheck, post(request, signal), PracticeCheckResponseSchema, REQUEST_IDLE_MS.model),
    learnMemory: (request, signal) => json(API_ROUTES.memoryLearn, post(request, signal), LearnMemoryResponseSchema, REQUEST_IDLE_MS.model),

    async *tutor(request, signal) {
      const w = watch(REQUEST_IDLE_MS.model, signal);
      try {
        yield* tutorEvents(await call(API_ROUTES.tutor, post(request, signal), w), w, signal);
      } finally {
        w.done();
      }
    },

    async talkLive(request, signal) {
      try {
        return await json(API_ROUTES.talkLive, post(request, signal), LiveTalkResponseSchema, REQUEST_IDLE_MS.model);
      } catch (e) {
        if (e instanceof ApiRequestError && e.error === "not_configured") return null;
        throw e;
      }
    },

    async *streamResource(request, signal) {
      const w = watch(REQUEST_IDLE_MS.model, signal);
      try {
        const res = await call(API_ROUTES.resource, post(request, signal), w);
        if (!res.body) {
          yield await res.text();
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const { done, value } = await reader.read().catch((e: unknown) => {
              if (w.timedOut()) throw tooSlow();
              if (signal?.aborted) throw e;
              throw new ApiRequestError("upstream_unavailable", "The connection dropped. Try again.", true);
            });
            w.touch();
            if (done) break;
            const text = decoder.decode(value, { stream: true });
            if (text) yield text;
          }
          const tail = decoder.decode();
          if (tail) yield tail;
        } finally {
          reader.releaseLock();
        }
      } finally {
        w.done();
      }
    },
  };

  async function* tutorEvents(res: Response, w: Watch, signal?: AbortSignal): AsyncGenerator<TutorEvent> {
    for await (const line of readLines(res, w, TUTOR_DROPPED, signal)) {
      let parsed: TutorEvent;
      try {
        parsed = TutorEventSchema.parse(JSON.parse(line));
      } catch {
        throw new ApiRequestError("analysis_failed", "Rewise's answer came back garbled. Try again.", true);
      }
      yield parsed;
      if (parsed.type === "done" || parsed.type === "error") return;
    }
    throw new ApiRequestError("upstream_unavailable", TUTOR_DROPPED, true);
  }
}

async function errorFromResponse(res: Response): Promise<ApiRequestError> {
  const retryableStatus = res.status >= 500;
  try {
    const parsed = ApiErrorSchema.safeParse(await res.json());
    if (parsed.success) {
      return new ApiRequestError(parsed.data.error, parsed.data.message, parsed.data.retryable || retryableStatus);
    }
  } catch {
    /* not JSON */
  }
  return new ApiRequestError(
    retryableStatus ? "upstream_unavailable" : "bad_request",
    retryableStatus ? "The server had a problem. Try again in a moment." : "The request was rejected.",
    retryableStatus,
  );
}

/** Yields non-empty NDJSON lines, correct across arbitrary chunk boundaries. `signal` is the caller's own. */
async function* readLines(res: Response, w: Watch, dropped: string, signal: AbortSignal | undefined = w.signal): AsyncGenerator<string> {
  if (!res.body) throw new ApiRequestError("analysis_failed", "The report stream was empty.", true);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read().catch((e: unknown) => {
        if (w.timedOut()) throw tooSlow();
        if (signal?.aborted) throw e;
        throw new ApiRequestError("upstream_unavailable", dropped, true);
      });
      w.touch();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) yield line;
        nl = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.trim();
  } finally {
    reader.releaseLock();
  }
}
