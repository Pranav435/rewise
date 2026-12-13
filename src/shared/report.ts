/**
 * Report contract (prompt.md §6). Owned by the orchestrator.
 * Validated at the API boundary on both sides with these schemas.
 * Vocabulary: see GLOSSARY.md.
 */
import { z } from "zod";

export const VERDICTS = ["solid", "partial", "missed", "wrong"] as const;
export const VerdictSchema = z.enum(VERDICTS);
export type Verdict = z.infer<typeof VerdictSchema>;

export const IMPORTANCES = ["core", "supporting"] as const;
export const ImportanceSchema = z.enum(IMPORTANCES);
export type Importance = z.infer<typeof ImportanceSchema>;

export const KEY_POINT_SOURCES = ["material", "general"] as const;
export const KeyPointSourceSchema = z.enum(KEY_POINT_SOURCES);
export type KeyPointSource = z.infer<typeof KeyPointSourceSchema>;

/**
 * Key points per topic: the analysis prompt targets 3 to 8 (prompt.md §6).
 * The boundary accepts 1 to 8 so that a borderline model answer never loses
 * a session (invariant 3 outranks the target). Logged in docs/SPEC.md.
 */
export const KEY_POINTS_TARGET_MIN = 3;
export const KEY_POINTS_MIN = 1;
export const KEY_POINTS_MAX = 8;

export const KeyPointSchema = z
  .object({
    id: z.string().min(1),
    /** What a complete explanation includes. */
    statement: z.string().min(1),
    importance: ImportanceSchema,
    verdict: VerdictSchema,
    /** Verbatim transcript quote; null only when missed. */
    evidence: z.string().min(1).nullable(),
    /** Present only when wrong. */
    correction: z.string().min(1).nullable(),
    source: KeyPointSourceSchema,
    /**
     * When the student's notes state this point wrongly (a factual mistake in a teacher's notes or a textbook page):
     * what the notes say, in one short sentence. The statement and the verdict go by the correct fact either way; the
     * report tags the point so the student knows to fix their notes. Absent on reports from before notes were checked.
     */
    notesError: z.string().min(1).optional(),
  })
  .superRefine((kp, ctx) => {
    if (kp.verdict === "missed" && kp.evidence !== null) {
      ctx.addIssue({ code: "custom", message: "missed key point must have evidence: null", path: ["evidence"] });
    }
    if (kp.verdict !== "missed" && kp.evidence === null) {
      ctx.addIssue({ code: "custom", message: `${kp.verdict} key point needs evidence`, path: ["evidence"] });
    }
    if (kp.verdict === "wrong" && kp.correction === null) {
      ctx.addIssue({ code: "custom", message: "wrong key point needs a correction", path: ["correction"] });
    }
    if (kp.verdict !== "wrong" && kp.correction !== null) {
      ctx.addIssue({ code: "custom", message: "correction is only allowed on wrong", path: ["correction"] });
    }
  });
export type KeyPoint = z.infer<typeof KeyPointSchema>;

export const BandSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type Band = z.infer<typeof BandSchema>;

export const TopicSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  keyPoints: z.array(KeyPointSchema).min(KEY_POINTS_MIN).max(KEY_POINTS_MAX),
  /** 0..1, computed in code (src/core/meter.ts), never by the model. */
  meter: z.number().min(0).max(1),
  /** Computed in code. */
  band: BandSchema,
});
export type Topic = z.infer<typeof TopicSchema>;

export const DoubtSchema = z.object({
  id: z.string().min(1),
  /** The student's question, cleaned up. */
  question: z.string().min(1),
  /** Verbatim transcript span. */
  quote: z.string().min(1),
  answer: z.string().min(1),
  topicId: z.string().min(1).nullable(),
});
export type Doubt = z.infer<typeof DoubtSchema>;

export const GapSchema = z
  .object({ fromMs: z.number().int().min(0), toMs: z.number().int().min(0) })
  .refine((g) => g.toMs >= g.fromMs, { message: "gap toMs must be >= fromMs" });
export type Gap = z.infer<typeof GapSchema>;

/** A topic the analysis found but had no time to check: named on the report with a way to check again. */
export const UnfinishedTopicSchema = z.object({ id: z.string().min(1), title: z.string().min(1) });
export type UnfinishedTopic = z.infer<typeof UnfinishedTopicSchema>;

export const REPORT_STATUSES = ["complete", "insufficient", "failed"] as const;
export const ReportStatusSchema = z.enum(REPORT_STATUSES);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

export const ReportSchema = z.object({
  sessionId: z.string().min(1),
  status: ReportStatusSchema,
  durationMs: z.number().int().min(0),
  topics: z.array(TopicSchema),
  doubts: z.array(DoubtSchema),
  /** Stretches where capture was interrupted (longer than the 30 s buffer). */
  gaps: z.array(GapSchema),
  /**
   * Topics found but not checked before the report's deadline (REPORT_DEADLINE_MS). Absent when every topic was
   * checked, and from reports made before there was a deadline.
   */
  unfinished: z.array(UnfinishedTopicSchema).optional(),
});
export type Report = z.infer<typeof ReportSchema>;
