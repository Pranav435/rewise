/**
 * Reads a board's official syllabus for a class and keeps it.
 *
 * getSyllabus(board, level): from the cache (the account store's `syllabi` table, shared by every student), else
 * from the board's own documents listed in sources.ts: each subject's PDF or page is downloaded, turned into text,
 * and the model lists its units and topics for that class (the document's own wording). The result is cached for
 * SYLLABUS_MAX_AGE_MS. Mock mode never touches the network: it answers from fixtures.ts.
 */
import { z } from "zod";
import { BOARD_LABELS, type BoardId } from "@shared/account";
import type { Level } from "@shared/level";
import { LEVEL_LABELS } from "@shared/level";
import { LlmError, type LlmClient } from "@shared/llm";
import {
  SyllabusSchema,
  SyllabusUnitSchema,
  SYLLABUS_SUBJECT_UNITS_MAX,
  type Syllabus,
  type SyllabusResponse,
  type SyllabusSubject,
} from "@shared/syllabus";
import { extractReadableText } from "../link/html";
import type { AccountStore } from "../accounts/store";
import { mockSyllabus } from "./fixtures";
import { bundledSyllabus } from "./bundled";
import { sourcesFor, type SyllabusSourceEntry } from "./sources";

export const SYLLABUS_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const CACHE_VERSION = "v1";
const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
/**
 * Text sent to the model per subject document. CBSE's 2026-27 Class 9 documents are competency tables of 38,000 to
 * 59,000 characters: at 48,000 the last chapters (Science's "Sound") were cut off.
 */
const MAX_DOCUMENT_CHARS = 80_000;
// Up to 12 documents per class (CBSE Classes 11-12); Workers allow six open connections per request.
const SUBJECT_CONCURRENCY = 4;

/** A background read that found nothing is not tried again for this long (a board's site down, a moved document). */
export const FAILED_READ_RETRY_MS = 10 * 60 * 1000;

/**
 * Reads under way and recent failures, kept per Worker isolate: sessions and every Talk it through turn ask to warm
 * the cache, and without this each one started its own read of up to 12 documents and as many model calls.
 */
export interface SyllabusReads {
  inFlight: Map<string, { since: number; reading: Promise<SyllabusResponse> }>;
  failedAt: Map<string, number>;
}

/**
 * A background read is joined only while younger than this. On Workers a read belongs to the request that started
 * it: if that request is cut off (its waitUntil allowance ends), the read never settles, and joining it would wait
 * forever.
 */
const IN_FLIGHT_MAX_MS = 2 * 60 * 1000;
export const createSyllabusReads = (): SyllabusReads => ({ inFlight: new Map(), failedAt: new Map() });

export interface SyllabusDeps {
  /** Shared reads (the isolate's); without it every call reads on its own. */
  reads?: SyllabusReads;
  store: AccountStore | null;
  llm: LlmClient;
  mode: "live" | "mock";
  fetch: typeof fetch;
  /** PDF bytes → text (Workers AI toMarkdown in the Worker). Without it, PDF sources are skipped. */
  pdfToText?: (bytes: Uint8Array) => Promise<string>;
  log: (event: string, data: Record<string, number | string | boolean>) => void;
  now: () => number;
  /** The copies shipped with the Worker (bundled.ts). Default: bundledSyllabus; none in the scripts that make them. */
  bundled?: (board: BoardId, level: Level) => Syllabus | null;
}

export const syllabusKey = (board: BoardId, level: Level): string => `${board}:${level}:${CACHE_VERSION}`;

/**
 * - "cache-only": answer from the cache (or mock fixtures); never downloads. Used inside a session, which must not
 *   wait on a board's website.
 * - "fetch": read the board's documents when the cache is missing or stale. Used when the student sets their board.
 * - "warm": as "fetch", in the background after a session missed the cache. A warm read already under way for the
 *   same board and class is joined, not repeated, and a board that failed recently is skipped.
 */
export async function getSyllabus(
  board: BoardId,
  level: Level,
  deps: SyllabusDeps,
  read: "cache-only" | "fetch" | "warm",
): Promise<SyllabusResponse> {
  const sources = sourcesFor(board, level);
  if (deps.mode === "mock") {
    const fixture = mockSyllabus(board, level, deps.now());
    return fixture ? { status: "ready", syllabus: fixture } : sources.length ? { status: "unavailable" } : { status: "unsupported" };
  }
  if (sources.length === 0) return { status: "unsupported" };

  const key = syllabusKey(board, level);
  let stale: Syllabus | null = null;
  try {
    const cached = await deps.store?.getSyllabus(key);
    if (cached) {
      const parsed = SyllabusSchema.safeParse(JSON.parse(cached.json));
      if (parsed.success) {
        if (deps.now() - cached.fetchedAt < SYLLABUS_MAX_AGE_MS) return { status: "ready", syllabus: parsed.data };
        stale = parsed.data;
      }
    }
  } catch {
    deps.log("syllabus.cache_failed", { board });
  }
  // Nothing fresh cached: the copy shipped with the Worker, for the boards and classes that have one (bundled.ts).
  const bundled = (deps.bundled ?? bundledSyllabus)(board, level);
  if (bundled) return { status: "ready", syllabus: bundled };
  const fallback: SyllabusResponse = stale ? { status: "ready", syllabus: stale } : { status: "unavailable" };
  if (read === "cache-only") return fallback;

  const reads = read === "warm" ? deps.reads : undefined;
  if (!reads) return readAndCache(board, level, key, sources, fallback, deps);
  const failed = reads.failedAt.get(key);
  if (failed !== undefined && deps.now() - failed < FAILED_READ_RETRY_MS) return fallback;
  const running = reads.inFlight.get(key);
  if (running && deps.now() - running.since < IN_FLIGHT_MAX_MS) return running.reading;
  const entry = { since: deps.now(), reading: readAndCache(board, level, key, sources, fallback, deps) };
  reads.inFlight.set(key, entry);
  void entry.reading.finally(() => {
    if (reads.inFlight.get(key) === entry) reads.inFlight.delete(key);
  });
  return entry.reading;
}

async function readAndCache(
  board: BoardId,
  level: Level,
  key: string,
  sources: readonly SyllabusSourceEntry[],
  fallback: SyllabusResponse,
  deps: SyllabusDeps,
): Promise<SyllabusResponse> {
  const started = deps.now();
  const subjects = await readSubjects(sources, board, level, deps);
  if (subjects.length === 0) {
    deps.log("syllabus.read_failed", { board, level, sources: sources.length, ms: deps.now() - started });
    deps.reads?.failedAt.set(key, deps.now());
    return fallback;
  }
  deps.reads?.failedAt.delete(key);
  const syllabus: Syllabus = { board, level, subjects, fetchedAt: deps.now() };
  try {
    await deps.store?.putSyllabus(key, JSON.stringify(syllabus), syllabus.fetchedAt);
  } catch {
    deps.log("syllabus.cache_failed", { board });
  }
  deps.log("syllabus.read", { board, level, subjects: subjects.length, of: sources.length, ms: deps.now() - started });
  return { status: "ready", syllabus };
}

async function readSubjects(
  sources: readonly SyllabusSourceEntry[],
  board: BoardId,
  level: Level,
  deps: SyllabusDeps,
): Promise<SyllabusSubject[]> {
  const out: Array<SyllabusSubject | null> = new Array(sources.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      out[i] = await readSubject(sources[i]!, board, level, deps).catch((error: unknown) => {
        deps.log("syllabus.subject_failed", {
          board,
          subject: sources[i]!.subject,
          reason: error instanceof LlmError ? "model" : "download",
        });
        return null;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(SUBJECT_CONCURRENCY, sources.length) }, worker));
  return out.filter((s): s is SyllabusSubject => s !== null && s.units.length > 0);
}

async function download(url: string, deps: SyllabusDeps): Promise<{ bytes: Uint8Array; type: string }> {
  const response = await deps.fetch(url, {
    headers: { accept: "application/pdf,text/html;q=0.9,*/*;q=0.5", "user-agent": "Rewise syllabus reader" },
    redirect: "follow",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_DOCUMENT_BYTES) throw new Error("document too large");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new Error("document too large");
  return { bytes, type: (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() };
}

const UnitsOutputSchema = z.object({ units: z.array(SyllabusUnitSchema).max(SYLLABUS_SUBJECT_UNITS_MAX) });

const SYSTEM = `You read an official school syllabus document published by an Indian or international school board, and list what it teaches in one subject for one class.
Rules:
- List the units or chapters for the requested class only, in the document's order, using the document's own names. If the document covers two classes (for example Class 9 and Class 10), use only the requested one.
- If the document is one course not divided by class (for example a two-year Cambridge IGCSE or A Level syllabus), list the whole course.
- If the document is a textbook's contents pages, its chapters are the units; give topics only where the contents name them.
- Under each unit, list its main topics as short phrases in the document's wording.
- Leave out marks, weightage, assessment schemes, question paper design, practicals lists, prescribed books and anything about other classes.
- If the document does not contain this subject for this class, return an empty list. Never invent units.`;

async function readSubject(source: SyllabusSourceEntry, board: BoardId, level: Level, deps: SyllabusDeps): Promise<SyllabusSubject> {
  const { bytes, type } = await download(source.url, deps);
  const isPdf = source.format === "pdf" || type === "application/pdf" || String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
  let text: string;
  if (isPdf) {
    if (!deps.pdfToText) throw new Error("no PDF reader");
    text = await deps.pdfToText(bytes);
  } else {
    text = extractReadableText(new TextDecoder().decode(bytes), MAX_DOCUMENT_CHARS).text;
  }
  text = text.slice(0, MAX_DOCUMENT_CHARS);
  if (text.trim().length < 200) throw new Error("no readable text");

  const output = await deps.llm.structured({
    purpose: "syllabus",
    system: SYSTEM,
    content: [
      {
        type: "text",
        text: `Board: ${BOARD_LABELS[board]}. Class: ${LEVEL_LABELS[level]}. Subject: ${source.subject}.\nDocument: ${source.title}${source.year ? ` (${source.year})` : ""}.\nThe document's text follows.`,
      },
      { type: "text", text },
    ],
    schema: UnitsOutputSchema,
    jsonSchema: z.toJSONSchema(UnitsOutputSchema) as Record<string, unknown>,
    effort: "low",
    maxTokens: 4000,
  });
  return {
    subject: source.subject,
    units: output.units,
    source: { url: source.url, title: source.title, year: source.year },
  };
}
