/**
 * Material: what the student uploads to ground the report (one photo or one PDF in P0).
 * The server digests it once at upload time and returns the digest; the server keeps nothing.
 * The client stores the digest with the session and sends it with /api/analyse.
 * Owned by the orchestrator.
 */
import { z } from "zod";

export const MATERIAL_KINDS = ["pdf", "image"] as const;
export const MaterialKindSchema = z.enum(MATERIAL_KINDS);
export type MaterialKind = z.infer<typeof MaterialKindSchema>;

export const MaterialFactSchema = z.object({
  id: z.string().min(1),
  /** One self-contained fact as the material states it, in English. */
  text: z.string().min(1),
  /** Short topic label the fact belongs to, e.g. "Photosynthesis". */
  topicHint: z.string().min(1),
});
export type MaterialFact = z.infer<typeof MaterialFactSchema>;

export const MaterialDigestSchema = z.object({
  id: z.string().min(1),
  kind: MaterialKindSchema,
  /** File name as uploaded, for display. */
  fileName: z.string().min(1),
  /** Short human title of what the material covers. */
  title: z.string().min(1),
  /** Topics the material covers. */
  topics: z.array(z.string().min(1)),
  /** Every checkable fact in the material, up to 80. */
  facts: z.array(MaterialFactSchema).max(80),
  /** PDF page count, null for images. */
  pages: z.number().int().min(1).nullable(),
});
export type MaterialDigest = z.infer<typeof MaterialDigestSchema>;

export const ACCEPTED_MATERIAL_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
