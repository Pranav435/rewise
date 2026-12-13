/**
 * Material: what the student uploads to ground the report: photos, PDFs and links, up to MAX_MATERIALS a session.
 * The server digests each one once at upload time and returns the digest; the server keeps nothing.
 * The client combines a session's digests into one (combineMaterials), stores it with the session and sends it with
 * /api/analyse, the resources and Talk it through.
 * Owned by the orchestrator.
 */
import { z } from "zod";

/** "link" (P1): a web page or a YouTube video's captions, fetched by the server from a URL. */
export const MATERIAL_KINDS = ["pdf", "image", "link"] as const;
export const MaterialKindSchema = z.enum(MATERIAL_KINDS);
export type MaterialKind = z.infer<typeof MaterialKindSchema>;

/** Notes a session can have: each is one upload and one model call, and every report pass reads them all. */
export const MAX_MATERIALS = 8;
/**
 * Facts a digest carries, a single long PDF's or a session's notes together. Every report pass, resource and Talk turn
 * reads them all, so more facts make each of those slower.
 */
export const MAX_MATERIAL_FACTS = 160;

export const MaterialFactSchema = z.object({
  id: z.string().min(1),
  /** One self-contained fact as the material states it, in English. */
  text: z.string().min(1),
  /** Short topic label the fact belongs to, e.g. "Photosynthesis". */
  topicHint: z.string().min(1),
});
export type MaterialFact = z.infer<typeof MaterialFactSchema>;

const MaterialFields = {
  id: z.string().min(1),
  kind: MaterialKindSchema,
  /** File name as uploaded, for display. For a link: the page or video title (else the host). */
  fileName: z.string().min(1),
  /** For a link: the URL it was read from. Absent for files. */
  url: z.string().optional(),
  /** Short human title of what the material covers. */
  title: z.string().min(1),
  /** Topics the material covers. */
  topics: z.array(z.string().min(1)),
  /** The checkable facts in the material, up to MAX_MATERIAL_FACTS. */
  facts: z.array(MaterialFactSchema).max(MAX_MATERIAL_FACTS),
  /** PDF page count, null for images and links. */
  pages: z.number().int().min(1).nullable(),
};

/** One upload's digest: a photo, a PDF or a link. */
export const MaterialPartSchema = z.object(MaterialFields);
export type MaterialPart = z.infer<typeof MaterialPartSchema>;

export const MaterialDigestSchema = z.object({
  ...MaterialFields,
  /**
   * Set when the session has several notes: each upload's own digest, in the order attached. The digest's own facts
   * are then all of theirs together (combineMaterials); requests to the server carry the parts without their facts
   * (materialForRequest).
   */
  parts: z.array(MaterialPartSchema).min(2).max(MAX_MATERIALS).optional(),
});
export type MaterialDigest = z.infer<typeof MaterialDigestSchema>;

/** The uploads a digest is made of: its parts, or the digest itself. */
export function materialParts(digest: MaterialDigest | null | undefined): MaterialPart[] {
  if (!digest) return [];
  return digest.parts?.length ? digest.parts : [digest];
}

/**
 * Up to `cap` items from several lists, taken in turn so that every list keeps a fair share, and returned list by
 * list in their own order.
 */
export function shareOut<T>(lists: readonly (readonly T[])[], cap: number): T[] {
  const quota = lists.map(() => 0);
  let total = 0;
  for (let progress = true; progress && total < cap; ) {
    progress = false;
    for (let i = 0; i < lists.length && total < cap; i++) {
      if (quota[i]! < lists[i]!.length) {
        quota[i]!++;
        total++;
        progress = true;
      }
    }
  }
  return lists.flatMap((list, i) => list.slice(0, quota[i]));
}

/** Topic titles without repeats (case and spacing ignored), first spelling kept. */
const topicKey = (topic: string): string => topic.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Up to `cap` facts, taken in turn from each topic (its topicHint, ignoring case and spacing) so that every topic keeps
 * a fair share, in their own order. The model lists a long text's facts from its start, more than are kept: keeping the
 * first ones left out whole sections (owner, 2026-12-13: a 43-page PDF's respiration pages had no facts).
 */
export function shareByTopic<T extends { topicHint: string }>(facts: readonly T[], cap: number): T[] {
  const topics = new Map<string, number[]>();
  facts.forEach((f, i) => {
    const key = topicKey(f.topicHint);
    const list = topics.get(key);
    if (list) list.push(i);
    else topics.set(key, [i]);
  });
  const kept = new Set(shareOut([...topics.values()], cap));
  return facts.filter((_, i) => kept.has(i));
}

/** Up to `cap` facts from several lists (a PDF's parts, a session's notes): a fair share of each list, and within it of each topic. */
export function shareFacts<T extends { topicHint: string }>(lists: readonly (readonly T[])[], cap: number): T[] {
  const quota = lists.map(() => 0);
  for (const i of shareOut(lists.map((list, i) => list.map(() => i)), cap)) quota[i]!++;
  return lists.flatMap((list, i) => shareByTopic(list, quota[i]!));
}

export function uniqueTopics(lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const topic of lists.flat()) {
    const key = topicKey(topic);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(topic.trim());
  }
  return out;
}

/**
 * A session's notes as one digest. One upload stays exactly as it was; several become a digest whose facts are a fair
 * share of each upload's (renumbered), with the uploads kept as `parts`. Digests that are themselves combined are
 * opened up, and an upload that appears twice counts once.
 */
export function combineMaterials(digests: readonly (MaterialDigest | null | undefined)[]): MaterialDigest | null {
  const seen = new Set<string>();
  const parts: MaterialPart[] = [];
  for (const part of digests.flatMap((d) => materialParts(d))) {
    if (seen.has(part.id)) continue;
    seen.add(part.id);
    parts.push(part);
  }
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  const kept = parts.slice(0, MAX_MATERIALS);
  const facts = shareFacts(
    kept.map((p) => p.facts),
    MAX_MATERIAL_FACTS,
  ).map((f, i) => ({ ...f, id: `f${i + 1}` }));
  const pages = kept.reduce((sum, p) => sum + (p.pages ?? 0), 0);
  return {
    id: `m-set-${kept.map((p) => p.id.replace(/^m-/, "")).join("-")}`,
    kind: kept[0]!.kind,
    fileName: kept.map((p) => p.fileName).join(", "),
    title: `${kept.length} notes: ${kept.map((p) => p.title).join("; ")}`,
    topics: uniqueTopics(kept.map((p) => p.topics)),
    facts,
    pages: pages > 0 ? pages : null,
    parts: kept,
  };
}

/** The digest as requests carry it: the parts describe the uploads, and their facts are already in the digest's own. */
export function materialForRequest(digest: MaterialDigest | null): MaterialDigest | null {
  if (!digest?.parts) return digest;
  return { ...digest, parts: digest.parts.map((p) => ({ ...p, facts: [] })) };
}

export const ACCEPTED_MATERIAL_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;

/** Limits for link material (P1, server-enforced). */
export const LINK_FETCH_TIMEOUT_MS = 8000;
export const LINK_MAX_BYTES = 2 * 1024 * 1024;
export const LINK_MAX_TEXT_CHARS = 40_000;
export const LINK_MAX_REDIRECTS = 3;
