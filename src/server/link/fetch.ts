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
  new LinkError(415, "unsupported_media", "Rewise couldn't read this video's captions. Add a photo or PDF of your notes instead.");
/** The site answered, and said no: trying again will not help, so the message says what will. */
export const blocked = (): LinkError =>
  new LinkError(502, "upstream_unavailable", "That site doesn't let Rewise read it. Add a photo or PDF of your notes instead.");
export const notFound = (): LinkError => new LinkError(400, "bad_request", "Rewise couldn't find that page. Check the link.");

/**
 * Sent with every link request. Without one, Wikipedia answers 403 (its policy asks for a descriptive agent with a
 * contact) and other sites refuse too (C5, 2026-12-13: Wikipedia, BBC Bitesize, Toppr and YouTube all failed). The
 * syllabus reader sends its own (src/server/syllabus/service.ts).
 */
export const LINK_USER_AGENT = "Mozilla/5.0 (compatible; RewiseBot/1.0; +https://rewise.playpaperclip.workers.dev)";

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
          "user-agent": LINK_USER_AGENT,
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
      // 404 and 410: no such page. Any other 4xx but 408 and 429: the site refuses readers like Rewise. The rest
      // (busy, down, a timeout) may pass: try again.
      if (res.status === 404 || res.status === 410) throw notFound();
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw blocked();
      throw unreachable();
    }
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    return { url, contentType, bytes: await readCapped(res, max, deps.signal) };
  }
}
