/**
 * Segment: a finalised piece of transcript with timestamps. Owned by the orchestrator.
 * Times are milliseconds since the session started (session clock, not provider clock).
 */
import { z } from "zod";

export const WordSchema = z.object({
  text: z.string(),
  startMs: z.number().min(0),
  endMs: z.number().min(0),
  /** Provider language tag when available, e.g. "hi" or "en". */
  lang: z.string().optional(),
});
export type Word = z.infer<typeof WordSchema>;

export const SegmentSchema = z.object({
  id: z.string().min(1),
  /** 0-based order within the session. */
  seq: z.number().int().min(0),
  text: z.string(),
  startMs: z.number().min(0),
  endMs: z.number().min(0),
  words: z.array(WordSchema).optional(),
});
export type Segment = z.infer<typeof SegmentSchema>;

/** Full transcript text as the analysis sees it: segment texts joined by single spaces. */
export function joinTranscript(segments: readonly Pick<Segment, "text">[]): string {
  return segments
    .map((s) => s.text.trim())
    .filter((t) => t.length > 0)
    .join(" ");
}
