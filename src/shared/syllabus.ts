/**
 * The official syllabus for a board and class, as Rewise uses it in sessions.
 *
 * The Worker reads each subject's syllabus from the board's own published document (src/server/syllabus/sources.ts),
 * turns it into units and topics, and caches the result. Sessions send only `{ board }` (the class is already in
 * every request); the Worker then holds the report to that syllabus: what is in scope, and the chapter names a
 * student of that board would know.
 */
import { z } from "zod";
import { BoardSchema } from "./account";
import { LevelSchema } from "./level";

export const SYLLABUS_UNIT_TOPICS_MAX = 30;
export const SYLLABUS_SUBJECT_UNITS_MAX = 40;

export const SyllabusUnitSchema = z.object({
  title: z.string().trim().min(1).max(200),
  topics: z.array(z.string().trim().min(1).max(240)).max(SYLLABUS_UNIT_TOPICS_MAX),
});
export type SyllabusUnit = z.infer<typeof SyllabusUnitSchema>;

export const SyllabusSourceSchema = z.object({
  /** The board's own document this subject was read from. */
  url: z.string().url(),
  /** e.g. "CBSE Curriculum 2025-26, Science (Class 9-10)". */
  title: z.string().max(200),
  /** Academic year or syllabus version, e.g. "2025-26" or "2026-2028". */
  year: z.string().max(40).nullable(),
});
export type SyllabusSource = z.infer<typeof SyllabusSourceSchema>;

export const SyllabusSubjectSchema = z.object({
  subject: z.string().trim().min(1).max(80),
  units: z.array(SyllabusUnitSchema).max(SYLLABUS_SUBJECT_UNITS_MAX),
  source: SyllabusSourceSchema,
});
export type SyllabusSubject = z.infer<typeof SyllabusSubjectSchema>;

export const SyllabusSchema = z.object({
  board: BoardSchema,
  level: LevelSchema,
  subjects: z.array(SyllabusSubjectSchema),
  /** Epoch ms when the board's documents were read. */
  fetchedAt: z.number().int(),
});
export type Syllabus = z.infer<typeof SyllabusSchema>;

/**
 * GET /api/syllabus?board=&level=
 * - ready: the syllabus, from cache or read just now.
 * - unsupported: no official source is on file for this board and class (Rewise then uses its general level guide).
 * - unavailable: the board's documents could not be read right now; try again later.
 */
export const SyllabusResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), syllabus: SyllabusSchema }),
  z.object({ status: z.literal("unsupported") }),
  z.object({ status: z.literal("unavailable") }),
]);
export type SyllabusResponse = z.infer<typeof SyllabusResponseSchema>;

/** Sent with analyse and resource requests when the student has chosen a board. */
export const CurriculumSchema = z.object({ board: BoardSchema });
export type Curriculum = z.infer<typeof CurriculumSchema>;
