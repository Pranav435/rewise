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
}

const OFFLINE_MESSAGE = "You seem to be offline. Your session is saved and will be analysed when you are back online.";
const TUTOR_DROPPED = "The connection dropped while Rewise was answering. Try again.";

export function createApiClient(fetchImpl: typeof fetch = (...a) => fetch(...a), base = ""): ApiClient {
  const call = async (path: string, init: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      res = await fetchImpl(base + path, init);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      throw new ApiRequestError("upstream_unavailable", OFFLINE_MESSAGE, true);
    }
    if (!res.ok) throw await errorFromResponse(res);
    return res;
  };

  const json = async <T>(
    path: string,
    init: RequestInit,
    schema: { parse(v: unknown): T },
  ): Promise<T> => {
    const res = await call(path, init);
    try {
      return schema.parse(await res.json());
    } catch {
      throw new ApiRequestError("internal", "The server sent a response we could not read.", true);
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
      ),

    async *analyse(request, signal) {
      const res = await call(API_ROUTES.analyse, post(request, signal));
      let terminal = false;
      for await (const line of readLines(res, signal)) {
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
      const { digest } = await json(API_ROUTES.material, { method: "POST", body: form }, MaterialResponseSchema);
      return digest;
    },

    async attachLinkMaterial(url, sessionId, level) {
      const { digest } = await json(API_ROUTES.materialLink, post({ url, sessionId, level }), MaterialResponseSchema);
      return digest;
    },

    recapSpeech: (request, signal) => json(API_ROUTES.recapSpeech, post(request, signal), RecapSpeechResponseSchema),
    checkPractice: (request, signal) => json(API_ROUTES.practiceCheck, post(request, signal), PracticeCheckResponseSchema),
    learnMemory: (request, signal) => json(API_ROUTES.memoryLearn, post(request, signal), LearnMemoryResponseSchema),

    async *tutor(request, signal) {
      const res = await call(API_ROUTES.tutor, post(request, signal));
      let terminal = false;
      for await (const line of readLines(res, signal, TUTOR_DROPPED)) {
        let parsed: TutorEvent;
        try {
          parsed = TutorEventSchema.parse(JSON.parse(line));
        } catch {
          throw new ApiRequestError("analysis_failed", "Rewise's answer came back garbled. Try again.", true);
        }
        if (parsed.type === "done" || parsed.type === "error") terminal = true;
        yield parsed;
        if (terminal) return;
      }
      if (!terminal) throw new ApiRequestError("upstream_unavailable", TUTOR_DROPPED, true);
    },

    async *streamResource(request, signal) {
      const res = await call(API_ROUTES.resource, post(request, signal));
      if (!res.body) {
        yield await res.text();
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read().catch((e: unknown) => {
            if (signal?.aborted) throw e;
            throw new ApiRequestError("upstream_unavailable", "The connection dropped. Try again.", true);
          });
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          if (text) yield text;
        }
        const tail = decoder.decode();
        if (tail) yield tail;
      } finally {
        reader.releaseLock();
      }
    },
  };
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

/** Yields non-empty NDJSON lines, correct across arbitrary chunk boundaries. */
async function* readLines(res: Response, signal?: AbortSignal, dropped: string = OFFLINE_MESSAGE): AsyncGenerator<string> {
  if (!res.body) throw new ApiRequestError("analysis_failed", "The report stream was empty.", true);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read().catch((e: unknown) => {
        if (signal?.aborted) throw e;
        throw new ApiRequestError("upstream_unavailable", dropped, true);
      });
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
