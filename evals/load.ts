/** Loads and validates the golden fixtures and turns each into an AnalyseRequest. */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AnalyseRequest } from "../src/shared/api";
import { LevelSchema } from "../src/shared/level";
import { MaterialDigestSchema } from "../src/shared/material";
import { KeyPointSourceSchema, ReportStatusSchema, VerdictSchema } from "../src/shared/report";
import type { Segment } from "../src/shared/segment";
import type { GoldenFixture } from "./types";

const MatchGroupsSchema = z.array(z.array(z.string().min(1)).min(1)).min(1);

const ExpectedKeyPointSchema = z.object({
  label: z.string().min(1),
  match: MatchGroupsSchema,
  verdict: z.union([VerdictSchema, z.array(VerdictSchema).min(1)]),
  source: KeyPointSourceSchema.optional(),
  correctionAny: z.array(z.string().min(1)).min(1).optional(),
});

export const GoldenFixtureSchema = z.object({
  id: z.string().min(1),
  description: z.string(),
  subject: z.string(),
  level: LevelSchema,
  traps: z.array(
    z.enum([
      "reference-session", "informal-correct", "confident-wrong", "doubt-word-no-question", "three-topics",
      "near-silent", "transcription-errors", "material", "devanagari", "doubt-negation", "indian-language",
      "natural-doubt", "doubt-lookalike",
    ]),
  ),
  lines: z.array(z.string()),
  durationMs: z.number().int().positive().optional(),
  material: MaterialDigestSchema.nullable(),
  noWrong: z.boolean().optional(),
  exact: z.boolean().optional(),
  beyondLevel: z.array(z.string().min(1)).min(1).optional(),
  expected: z.object({
    status: ReportStatusSchema,
    topics: z.array(
      z.object({ label: z.string().min(1), titleAny: z.array(z.string().min(1)).min(1), keyPoints: z.array(ExpectedKeyPointSchema) }),
    ),
    doubts: z.array(z.object({ label: z.string().min(1), match: MatchGroupsSchema, answerAny: z.array(z.string().min(1)) })),
  }),
}) satisfies z.ZodType<GoldenFixture>;

export const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), "golden");

export function loadFixtures(dir: string = GOLDEN_DIR): GoldenFixture[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  return files.map((file) => {
    const raw: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
    const parsed = GoldenFixtureSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    return parsed.data;
  });
}

const MS_PER_WORD = 400;
const PAUSE_MS = 300;
const FIRST_START_MS = 500;
const TAIL_MS = 1000;

/** Synthetic timing: 400 ms per word, 300 ms between segments, first at 500 ms. */
export function buildRequest(fixture: GoldenFixture): AnalyseRequest {
  const segments: Segment[] = [];
  let cursor = FIRST_START_MS;
  fixture.lines.forEach((text, i) => {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const endMs = cursor + words * MS_PER_WORD;
    segments.push({ id: `s${i}`, seq: i, text, startMs: cursor, endMs });
    cursor = endMs + PAUSE_MS;
  });
  const lastEnd = segments.length > 0 ? segments[segments.length - 1]!.endMs : 0;
  return {
    sessionId: `eval-${fixture.id}`,
    level: fixture.level,
    durationMs: fixture.durationMs ?? lastEnd + TAIL_MS,
    segments,
    gaps: [],
    material: fixture.material,
  };
}
