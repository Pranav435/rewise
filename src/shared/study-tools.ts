/**
 * Study tools a session keeps (owner, 2026-12-13): "once a student clicks on a study tool ... it should keep generating
 * in the background and the student should be able to do other things on the app and come back to it ... This should
 * also be saved in the session forever, unless regenerated."
 *
 * What is kept: the text of each tool made for a session (the 2-minute recap, an exam-ready answer per topic, a gap
 * fix per key point, a set of practice questions per topic), one of each, the newest. The recap's voice is made on the
 * phone from its text when it is played, so no audio is ever stored (decision 7).
 *
 * Where: on the phone with its session (IndexedDB, deleted with it), and for a signed-in student with the account
 * beside the session's report (deleted with it), so they are there again after signing in on any phone.
 */
import { z } from "zod";
import { PRACTICE_TYPES, PracticeTypeSchema, type ResourceRequest } from "./api";

/** A tool's text, at most (an exam answer or a practice set runs to a few thousand characters). */
export const STUDY_TOOL_MAX_CHARS = 20_000;
/** Tools one session keeps, at most: a recap, and an answer, a fix and a practice set for each topic and gap. */
export const STUDY_TOOLS_MAX = 60;

export const STUDY_TOOL_KINDS = ["recap", "exam-answer", "gap-fix", "practice"] as const;
export type StudyToolKind = (typeof STUDY_TOOL_KINDS)[number];

export const SavedToolSchema = z.object({
  /** Which one it is (toolKey): the recap, or a kind and the topic (and key point) it is for. */
  key: z.string().min(1).max(200),
  kind: z.enum(STUDY_TOOL_KINDS),
  text: z.string().min(1).max(STUDY_TOOL_MAX_CHARS),
  /** Practice: the kinds of question it was asked for. */
  types: z.array(PracticeTypeSchema).min(1).max(PRACTICE_TYPES.length).optional(),
  /** Epoch ms: when it was made. The newer of two copies (phone, account) is kept. */
  madeAt: z.number().int().min(0),
});
export type SavedTool = z.infer<typeof SavedToolSchema>;

/** One session's tools, as one document (the phone's copy and the account's). */
export const SessionToolsSchema = z.object({
  sessionId: z.string().min(1).max(64),
  tools: z.array(SavedToolSchema).max(STUDY_TOOLS_MAX),
  updatedAt: z.number().int().min(0),
});
export type SessionTools = z.infer<typeof SessionToolsSchema>;

/** The key a tool is kept under: one recap a session, and one of each other kind for each topic or key point. */
export function toolKey(request: ResourceRequest): string {
  switch (request.kind) {
    case "recap":
      return toolKeyOf("recap");
    case "gap-fix":
      return toolKeyOf("gap-fix", request.topic.id, request.keyPointId);
    default:
      return toolKeyOf(request.kind, request.topic.id);
  }
}

/** toolKey from the parts of a request (the tools list knows a topic and key point before any request exists). */
export function toolKeyOf(kind: StudyToolKind, topicId?: string, keyPointId?: string): string {
  switch (kind) {
    case "recap":
      return "recap";
    case "gap-fix":
      return `gap-fix:${topicId}:${keyPointId}`;
    default:
      return `${kind}:${topicId}`;
  }
}

/**
 * Two copies of a session's tools as one: for each key the newer, and every tool either has. Null when `b` adds
 * nothing to `a`.
 */
export function mergeTools(a: readonly SavedTool[], b: readonly SavedTool[]): SavedTool[] | null {
  const byKey = new Map(a.map((t) => [t.key, t]));
  let changed = false;
  for (const t of b) {
    const mine = byKey.get(t.key);
    if (!mine || t.madeAt > mine.madeAt) {
      byKey.set(t.key, t);
      changed = true;
    }
  }
  return changed ? newestFirst([...byKey.values()]) : null;
}

/** Newest first, and no more than a session keeps. */
export function newestFirst(tools: readonly SavedTool[]): SavedTool[] {
  return [...tools].sort((x, y) => y.madeAt - x.madeAt).slice(0, STUDY_TOOLS_MAX);
}
