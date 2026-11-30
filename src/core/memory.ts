/**
 * Memory logic, pure (contract: src/shared/memory.ts). The phone runs it: merging what a session showed into the
 * stored notes, forgetting a deleted session, choosing the notes a prompt sees, and matching a topic with the
 * student's earlier result on it.
 */
import type { LearnMemoryResponse } from "@shared/api";
import type { Report, Topic } from "@shared/report";
import {
  MAX_LEARNED_MEMORIES,
  MAX_SEEN,
  MAX_TOPIC_HISTORY,
  MEMORY_TEXT_MAX,
  type EarlierResult,
  type Memory,
  type PromptMemory,
  type TopicHistory,
} from "@shared/memory";

export interface MemoryChange {
  /** Notes to insert or replace. */
  put: Memory[];
  /** Ids to delete. */
  remove: string[];
}

export interface LearningResult extends MemoryChange {
  /** Every note after the change, most recently updated first. */
  memories: Memory[];
  /** Notes this session added. */
  added: string[];
  /** Existing notes this session showed again. */
  reinforced: string[];
}

const STOP_WORDS = new Set(
  "a an the of and or to in on at for is are am was were be i me my you your it its as by with that this".split(" "),
);

/** Content words of a note or title: lower case, letters and digits only, plurals folded, stop words dropped. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    // Single letters are left-overs of apostrophes ("Newton's" → "newton", "s"), not words.
    .filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP_WORDS.has(w));
}

function jaccard(a: readonly string[], b: readonly string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared);
}

/** Two key point statements check the same fact (reports word the same point a little differently each time). */
export function similarStatement(a: string, b: string): boolean {
  return jaccard(contentWords(a), contentWords(b)) >= 0.6;
}

/** Two notes say the same thing (same kind, nearly the same words). Guards against the model repeating a note. */
export function sameNote(a: Pick<Memory, "kind" | "text">, b: Pick<Memory, "kind" | "text">): boolean {
  return a.kind === b.kind && jaccard(contentWords(a.text), contentWords(b.text)) >= 0.7;
}

/** A note's text cleaned for storage: one line, at most MEMORY_TEXT_MAX characters, cut at a word. */
export function cleanNoteText(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= MEMORY_TEXT_MAX) return one;
  const cut = one.slice(0, MEMORY_TEXT_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MEMORY_TEXT_MAX / 2)).trimEnd()}…`;
}

const byRecent = (a: Memory, b: Memory): number => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
/** How much a note has earned its place: sessions that showed it, then how recent. */
const byWeight = (a: Memory, b: Memory): number => b.sessionIds.length - a.sessionIds.length || byRecent(a, b);

/**
 * Merges one session's observations into the notes. A note the session showed again gains the session id (and the
 * sharper wording); a near-duplicate of an existing note counts as showing it again; outdated learned notes are
 * deleted; past MAX_LEARNED_MEMORIES the least-seen, oldest learned notes go, never one this session touched.
 * The student's own notes are never changed or removed here.
 */
export function applyLearning(
  current: readonly Memory[],
  response: LearnMemoryResponse,
  sessionId: string,
  now: number,
  newId: () => string,
): LearningResult {
  const notes = new Map(current.map((m) => [m.id, m]));
  const remove = new Set<string>();
  const put = new Map<string, Memory>();
  const added: string[] = [];
  const reinforced: string[] = [];

  for (const id of response.outdated) {
    const note = notes.get(id);
    if (note && note.source === "learned") {
      notes.delete(id);
      remove.add(id);
    }
  }

  for (const obs of response.observations) {
    const text = cleanNoteText(obs.text);
    if (!text) continue;
    const named = obs.sameAs ? notes.get(obs.sameAs) : undefined;
    const target =
      named && named.source === "learned" && named.kind === obs.kind
        ? named
        : [...notes.values()].find((m) => m.source === "learned" && sameNote(m, { kind: obs.kind, text }));
    if (target) {
      if (added.includes(target.id) || reinforced.includes(target.id)) continue;
      const next: Memory = {
        ...target,
        text,
        sessionIds: target.sessionIds.includes(sessionId) ? target.sessionIds : [...target.sessionIds, sessionId],
        updatedAt: now,
      };
      notes.set(next.id, next);
      put.set(next.id, next);
      reinforced.push(next.id);
    } else {
      const told = [...notes.values()].find((m) => m.source === "student" && sameNote({ kind: obs.kind, text: m.text }, { kind: obs.kind, text }));
      if (told) continue; // the student already said it in their own words
      const note: Memory = { id: newId(), kind: obs.kind, text, source: "learned", sessionIds: [sessionId], createdAt: now, updatedAt: now };
      notes.set(note.id, note);
      put.set(note.id, note);
      added.push(note.id);
    }
  }

  const touched = new Set([...added, ...reinforced]);
  const learned = [...notes.values()].filter((m) => m.source === "learned").sort(byWeight);
  let excess = learned.length - MAX_LEARNED_MEMORIES;
  for (const note of [...learned].reverse()) {
    if (excess <= 0) break;
    if (touched.has(note.id)) continue;
    notes.delete(note.id);
    put.delete(note.id);
    remove.add(note.id);
    excess--;
  }

  return {
    memories: [...notes.values()].sort(byRecent),
    put: [...put.values()],
    remove: [...remove],
    added: added.filter((id) => notes.has(id)),
    reinforced: reinforced.filter((id) => notes.has(id)),
  };
}

/** A deleted session takes what was learned only from it: its id leaves every note, and notes left with none go. */
export function forgetSession(current: readonly Memory[], sessionId: string, now: number): MemoryChange {
  const put: Memory[] = [];
  const remove: string[] = [];
  for (const m of current) {
    if (!m.sessionIds.includes(sessionId)) continue;
    const sessionIds = m.sessionIds.filter((id) => id !== sessionId);
    if (m.source === "learned" && sessionIds.length === 0) remove.push(m.id);
    else put.push({ ...m, sessionIds, updatedAt: now });
  }
  return { put, remove };
}

/** The notes after a change, most recently updated first. */
export function withChange(current: readonly Memory[], change: MemoryChange): Memory[] {
  const notes = new Map(current.map((m) => [m.id, m]));
  for (const id of change.remove) notes.delete(id);
  for (const m of change.put) notes.set(m.id, m);
  return [...notes.values()].sort(byRecent);
}

/**
 * The notes a request carries: the student's own first, then the most-seen, most recent. A learned note carries how
 * many sessions showed it, so the prompt can lean on what Rewise has heard again and again.
 */
export function promptMemories(memories: readonly Memory[]): PromptMemory[] {
  const told = memories.filter((m) => m.source === "student").sort(byRecent);
  const learned = memories.filter((m) => m.source === "learned").sort(byWeight);
  return [
    ...told.map(({ kind, text }) => ({ kind, text })),
    ...learned.map(({ kind, text, sessionIds }) => ({ kind, text, seen: Math.min(sessionIds.length, MAX_SEEN) })),
  ];
}

/**
 * Two topic titles name the same topic: the same content words, or one title's words all inside the other's
 * ("Photosynthesis" and "Photosynthesis in plants", "Law of demand" and "Demand").
 */
export function sameTopic(a: string, b: string): boolean {
  const A = [...new Set(contentWords(a))];
  const B = [...new Set(contentWords(b))];
  if (A.length === 0 || B.length === 0) return false;
  const [small, big] = A.length <= B.length ? [A, B] : [B, A];
  return small.every((w) => big.includes(w)) || jaccard(A, B) >= 0.6;
}

/**
 * For each topic, the newest earlier result on the same topic. `earlier` is newest first and holds only sessions
 * that started before this one.
 */
export function earlierResults(
  topics: readonly Pick<Topic, "id" | "title">[],
  earlier: ReadonlyArray<{ sessionId: string; startedAt: number; report: Report }>,
): Record<string, EarlierResult> {
  const out: Record<string, EarlierResult> = {};
  for (const { sessionId, startedAt, report } of earlier) {
    if (report.status !== "complete") continue;
    for (const topic of topics) {
      if (out[topic.id]) continue;
      const match = report.topics.find((t) => sameTopic(t.title, topic.title));
      if (!match) continue;
      out[topic.id] = {
        sessionId,
        startedAt,
        band: match.band,
        missed: match.keyPoints.filter((k) => k.verdict === "missed" || k.verdict === "partial").map((k) => k.statement).slice(0, 8),
        wrong: match.keyPoints.filter((k) => k.verdict === "wrong").map((k) => k.statement).slice(0, 8),
      };
    }
    if (topics.every((t) => out[t.id])) break;
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Earlier results as a prompt sees them, in topic order. */
export function topicHistory(
  topics: readonly Pick<Topic, "id" | "title">[],
  results: Readonly<Record<string, EarlierResult>>,
  now: number,
): TopicHistory[] {
  return topics
    .flatMap((t) => {
      const r = results[t.id];
      return r ? [{ topic: t.title.slice(0, 200), daysAgo: Math.max(0, Math.floor((now - r.startedAt) / DAY_MS)), missed: r.missed, wrong: r.wrong }] : [];
    })
    .slice(0, MAX_TOPIC_HISTORY);
}
