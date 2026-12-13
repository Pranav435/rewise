/**
 * Syllabi read ahead of time from the boards' own documents (scripts/bundle-syllabus.ts) and shipped with the Worker,
 * so the commonest board and classes have theirs even when the board's site cannot be read from Cloudflare (C12,
 * 2026-12-13: CBSE Class 9 never loaded live, though its documents open fine from India). Used when nothing fresher
 * is cached, and only while sources.ts still lists the documents a copy was read from: a board's new documents are
 * read live until the copy is made again.
 */
import type { BoardId } from "@shared/account";
import type { Level } from "@shared/level";
import { SyllabusSchema, type Syllabus } from "@shared/syllabus";
import cbse9 from "./bundled-copies/cbse-class-9.json";
import cbse10 from "./bundled-copies/cbse-class-10.json";
import { sourcesFor } from "./sources";

const BUNDLED: Readonly<Record<string, unknown>> = { "cbse:class-9": cbse9, "cbse:class-10": cbse10 };
const parsed = new Map<string, Syllabus | null>();

export function bundledSyllabus(board: BoardId, level: Level): Syllabus | null {
  const key = `${board}:${level}`;
  if (!parsed.has(key)) {
    const result = SyllabusSchema.safeParse(BUNDLED[key]);
    const syllabus = result.success && result.data.board === board && result.data.level === level ? result.data : null;
    parsed.set(key, syllabus);
  }
  const syllabus = parsed.get(key) ?? null;
  if (!syllabus) return null;
  const listed = new Set(sourcesFor(board, level).map((s) => s.url));
  return syllabus.subjects.every((s) => listed.has(s.source.url)) && syllabus.subjects.length === listed.size ? syllabus : null;
}
