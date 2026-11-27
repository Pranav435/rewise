/**
 * Guarded fetch for link material: manual redirects (each hop re-checked by parseSafeUrl),
 * one shared abort signal, and a streamed body read that stops at the byte cap.
 */
import { LINK_MAX_BYTES, LINK_MAX_REDIRECTS } from "@shared/material";
import { LINK_REFUSED_MESSAGE, parseSafeUrl } from "./safety";

export type LinkErrorCode = "bad_request" | "too_large" | "unsupported_media" | "upstream_unavailable";

export class LinkError extends Error {
  constructor(
    readonly status: 400 | 413 | 415 | 502,
    readonly code: LinkErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "LinkError";
  }
}

export const refused = (): LinkError => new LinkError(400, "bad_request", LINK_REFUSED_MESSAGE);
export const unreachable = (): LinkError =>
  new LinkError(502, "upstream_unavailable", "Rewise couldn't load that link. Try again in a moment.", true);
export const noCaptions = (): LinkError =>
  new LinkError(415, "unsupported_media", "This video has no captions Rewise can read.");

export interface LinkFetchDeps {
  fetch: typeof fetch;
  signal: AbortSignal;
  maxBytes?: number;
  headers?: Record<string, string>;
}

export interface FetchedBody {
  url: URL;
  contentType: string;
  bytes: Uint8Array;
}

async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new LinkError(413, "too_large", "That page is too large to read.");
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) throw unreachable();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new LinkError(413, "too_large", "That page is too large to read.");
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    throw e instanceof LinkError ? e : unreachable();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export async function fetchGuarded(start: URL, deps: LinkFetchDeps): Promise<FetchedBody> {
  const max = deps.maxBytes ?? LINK_MAX_BYTES;
  let url = start;
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await deps.fetch(url.href, {
        method: "GET",
        redirect: "manual",
        signal: deps.signal,
        headers: {
          accept: "text/html,text/plain;q=0.9,*/*;q=0.5",
          "accept-language": "en-IN,en;q=0.9,hi;q=0.7",
          ...deps.headers,
        },
      });
    } catch {
      throw unreachable();
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw unreachable();
      if (hop >= LINK_MAX_REDIRECTS) throw new LinkError(502, "upstream_unavailable", "That link redirects too many times.");
      let next: URL | null = null;
      try {
        next = parseSafeUrl(new URL(location, url).href);
      } catch {
        next = null;
      }
      if (!next) throw refused();
      url = next;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw unreachable();
    }
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    return { url, contentType, bytes: await readCapped(res, max, deps.signal) };
  }
}
