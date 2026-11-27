import { LINK_MAX_TEXT_CHARS } from "@shared/material";
import { fetchGuarded, LinkError, type LinkFetchDeps } from "./fetch";
import { extractReadableText } from "./html";
import { readYoutube, youtubeVideoId } from "./youtube";
import { capText, collapseSpace } from "./text";

export { LinkError } from "./fetch";
export { parseSafeUrl, LINK_REFUSED_MESSAGE } from "./safety";

export interface LinkText {
  kind: "youtube" | "page";
  host: string;
  title: string | null;
  text: string;
  /** Bytes read from the network (for logging). */
  bytes: number;
}

function charsetOf(contentType: string, head: string): string {
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType) ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
  return m?.[1]?.toLowerCase() ?? "utf-8";
}

function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  try {
    return new TextDecoder(charsetOf(contentType, head)).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Reads the text of an already-validated URL. Throws LinkError. */
export async function readLink(url: URL, deps: LinkFetchDeps): Promise<LinkText> {
  const id = youtubeVideoId(url);
  if (id) {
    const yt = await readYoutube(id, deps);
    return { kind: "youtube", host: "youtube.com", title: yt.title, text: yt.text, bytes: yt.text.length };
  }
  const body = await fetchGuarded(url, deps);
  const type = body.contentType.split(";")[0]!.trim();
  if (type !== "text/html" && type !== "text/plain" && type !== "application/xhtml+xml") {
    throw new LinkError(415, "unsupported_media", "Rewise can read web pages and plain text, not that kind of file.");
  }
  const raw = decode(body.bytes, body.contentType);
  const host = body.url.hostname;
  if (type === "text/plain") {
    return { kind: "page", host, title: null, text: capText(raw.replace(/\r\n?/g, "\n").trim(), LINK_MAX_TEXT_CHARS), bytes: body.bytes.length };
  }
  const page = extractReadableText(raw);
  if (collapseSpace(page.text).length === 0) {
    throw new LinkError(415, "unsupported_media", "Rewise couldn't find any readable text on that page.");
  }
  return { kind: "page", host, title: page.title, text: page.text, bytes: body.bytes.length };
}
