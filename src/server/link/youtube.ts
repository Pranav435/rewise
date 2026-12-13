/**
 * YouTube captions: watch page -> ytInitialPlayerResponse -> caption track -> text.
 * Unofficial and fragile by nature; anything unexpected (consent page, bot check, no tracks,
 * empty caption body, the watch page refused) is reported as "couldn't read this video's captions". The screen no
 * longer offers YouTube: on 2026-12-13 no video's captions could be read, not even a captioned one.
 */
import { LINK_MAX_BYTES, LINK_MAX_TEXT_CHARS } from "@shared/material";
import { fetchGuarded, LinkError, noCaptions, type LinkFetchDeps } from "./fetch";
import { parseSafeUrl } from "./safety";
import { capText, collapseSpace, decodeEntities } from "./text";

const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const ID = /^[A-Za-z0-9_-]{11}$/;

export function youtubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
  else if (YT_HOSTS.has(host)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") id = parts[1] ?? null;
  }
  return id && ID.test(id) ? id : null;
}

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

/** The JSON object assigned to ytInitialPlayerResponse, found by brace matching (string aware). */
export function extractPlayerResponse(html: string): unknown {
  const at = html.search(/ytInitialPlayerResponse\s*=\s*\{/);
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);

export function captionTracks(player: unknown): CaptionTrack[] {
  const list = asRecord(asRecord(asRecord(asRecord(player)?.captions)?.playerCaptionsTracklistRenderer))?.captionTracks;
  if (!Array.isArray(list)) return [];
  return list.flatMap((t): CaptionTrack[] => {
    const r = asRecord(t);
    if (!r || typeof r.baseUrl !== "string" || typeof r.languageCode !== "string") return [];
    return [{ baseUrl: r.baseUrl, languageCode: r.languageCode, ...(typeof r.kind === "string" ? { kind: r.kind } : {}) }];
  });
}

const langRank = (code: string): number => (/^en(\b|-)/i.test(code) ? 0 : /^hi(\b|-)/i.test(code) ? 1 : 2);

/** English (incl. en-IN), then Hindi, then anything; a human track beats an auto-generated one. */
export function pickTrack(tracks: readonly CaptionTrack[]): CaptionTrack | null {
  const score = (t: CaptionTrack) => langRank(t.languageCode) * 2 + (t.kind === "asr" ? 1 : 0);
  return [...tracks].sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** Caption body (json3 or XML) to plain text. */
export function parseCaptions(body: string): string {
  const trimmed = body.trimStart();
  const parts: string[] = [];
  if (trimmed.startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return "";
    }
    const events = asRecord(data)?.events;
    if (!Array.isArray(events)) return "";
    for (const e of events) {
      const segs = asRecord(e)?.segs;
      if (!Array.isArray(segs)) continue;
      const line = segs.map((s) => (typeof asRecord(s)?.utf8 === "string" ? (asRecord(s)!.utf8 as string) : "")).join("");
      if (collapseSpace(line)) parts.push(collapseSpace(line));
    }
  } else {
    // Linear indexOf scan (no backtracking regex). Bounded to LINK_MAX_BYTES.
    const xml = trimmed.length > LINK_MAX_BYTES ? trimmed.slice(0, LINK_MAX_BYTES) : trimmed;
    let pos = 0;
    const exhausted = new Set<string>(); // tags with no closing tag left: never search for them again
    while (pos < xml.length) {
      const lt = xml.indexOf("<", pos);
      if (lt < 0) break;
      const m = /^<(text|p)(?=[\s>/])/.exec(xml.slice(lt, lt + 8));
      if (!m) {
        pos = lt + 1;
        continue;
      }
      const tagName = m[1]!;
      if (exhausted.has(tagName)) {
        pos = lt + 1;
        continue;
      }
      const gt = xml.indexOf(">", lt);
      if (gt < 0) break;
      if (xml[gt - 1] === "/") {
        pos = gt + 1;
        continue;
      }
      const close = xml.indexOf(`</${tagName}>`, gt + 1);
      if (close < 0) {
        exhausted.add(tagName);
        pos = gt + 1;
        continue;
      }
      // caption XML is escaped twice: &amp;#39; -> &#39; -> '
      const line = collapseSpace(decodeEntities(decodeEntities(xml.slice(gt + 1, close).replace(/<[^>]+>/g, ""))));
      if (line) parts.push(line);
      pos = close + tagName.length + 3;
    }
  }
  return parts.join(" ");
}

export interface YoutubeResult {
  title: string | null;
  text: string;
}

export async function readYoutube(id: string, deps: LinkFetchDeps): Promise<YoutubeResult> {
  const page = parseSafeUrl(`https://www.youtube.com/watch?v=${id}&hl=en`)!;
  let watch;
  try {
    watch = await fetchGuarded(page, {
      ...deps,
      headers: { ...deps.headers, cookie: "CONSENT=YES+1; SOCS=CAI" },
    });
  } catch (e) {
    // YouTube refusing or throttling a server (it answered the Worker so, 2026-12-13) will not pass on a retry: say
    // what to do instead rather than "try again in a moment".
    if (e instanceof LinkError && e.code === "upstream_unavailable" && !deps.signal.aborted) throw noCaptions();
    throw e;
  }
  if (!YT_HOSTS.has(watch.url.hostname)) throw noCaptions(); // redirected to a consent page
  const html = new TextDecoder().decode(watch.bytes);
  const player = extractPlayerResponse(html);
  if (!player) throw noCaptions();
  const rawTitle = asRecord(asRecord(player)?.videoDetails)?.title;
  const title = typeof rawTitle === "string" && rawTitle.trim() ? capText(collapseSpace(rawTitle), 200) : null;
  const track = pickTrack(captionTracks(player));
  if (!track) throw noCaptions();

  const captionUrl = (() => {
    try {
      const u = new URL(decodeEntities(track.baseUrl));
      if (!u.searchParams.has("fmt")) u.searchParams.set("fmt", "json3");
      return parseSafeUrl(u.href);
    } catch {
      return null;
    }
  })();
  if (!captionUrl || !/(^|\.)youtube\.com$/.test(captionUrl.hostname) || captionUrl.protocol !== "https:") throw noCaptions();
  let body: string;
  try {
    body = new TextDecoder().decode((await fetchGuarded(captionUrl, deps)).bytes);
  } catch (e) {
    if (e instanceof LinkError && e.code === "upstream_unavailable" && !deps.signal.aborted) throw noCaptions();
    throw e;
  }
  const text = capText(parseCaptions(body), LINK_MAX_TEXT_CHARS);
  if (!text) throw noCaptions();
  return { title, text };
}
