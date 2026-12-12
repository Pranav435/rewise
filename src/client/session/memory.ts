/**
 * The phone's side of memory (contract: src/shared/memory.ts): it keeps the notes snapshot, learns from each finished
 * session, forgets what a deleted session taught, and builds the `student` context a request carries. The session
 * engine (engine.ts) owns one and calls it at the right moments; the UI reaches it through SessionController.memory.
 *
 * Notes belong to one owner: DEVICE_OWNER. Sign-in (planned, optional) would switch `owner` to the account and
 * reload; nothing else here depends on who the owner is.
 */
import type { LearnMemoryRequest, TutorTurn } from "@shared/api";
import { MIN_WORDS_FOR_ANALYSIS } from "@shared/config";
import type { LearningState, MemorySnapshot, SessionController, UsualMix } from "@shared/controller";
import { MIN_PROFILE_WORDS, type LanguageProfile } from "@shared/language";
import {
  DEFAULT_MEMORY_PREFS,
  DEVICE_OWNER,
  LEARN_MAX_WORDS,
  LEARNED_MEMORY_KINDS,
  MAX_MEMORIES,
  MAX_SEEN,
  MAX_TOLD_MEMORIES,
  MEMORY_TEXT_MAX,
  type EarlierResult,
  type Memory,
  type MemoryPrefs,
  type StudentContext,
} from "@shared/memory";
import type { Report, Topic } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { MemoryRepository, SessionRecord, StudyRepository, TalkRepository } from "@shared/storage";
import type { TalkTurn } from "@shared/talk";
import { languageProfileOfText, mergeProfiles, sumProfiles } from "../../core/language";
import {
  applyLearning,
  earlierResults,
  forgetSession,
  promptMemories,
  sameNote,
  topicHistory,
  withChange,
  type MemoryChange,
} from "../../core/memory";

export interface MemoryDeps {
  repo: StudyRepository;
  memories: MemoryRepository;
  learn(request: LearnMemoryRequest): Promise<import("@shared/api").LearnMemoryResponse>;
  now(): number;
  isOnline(): boolean;
  randomId(): string;
  log(message: string, error?: unknown): void;
  /** Resolves once every pending session write has landed (the engine's write chain). */
  settled(): Promise<unknown>;
  /** True for a session the student deleted in this run. */
  isDeleted(sessionId: string): boolean;
  /** Whose notes these are: DEVICE_OWNER, or `user:<id>` when signed in. Default DEVICE_OWNER. */
  owner?: string;
  /** Without an account nothing is kept, so memory stays off (and is never switched on). */
  keepNothing?: boolean;
  /** Talk it through's conversations (src/shared/talk.ts), to learn from what the student said in them. */
  talk?: TalkRepository;
}

/** The sample report is canned: it never teaches Rewise anything and never has earlier results. */
const isSample = (sessionId: string | null): boolean => sessionId?.startsWith("sample-") === true;

/** The segments from the start of a session up to `max` words: the learning call reads no more (LEARN_MAX_WORDS). */
function firstWords<T extends { text: string }>(segments: readonly T[], max: number): T[] {
  const out: T[] = [];
  let words = 0;
  for (const s of segments) {
    const n = (s.text.match(/\S+/g) ?? []).length;
    if (n > 0 && words + n > max && out.length > 0) break;
    out.push(s);
    words += n;
  }
  return out;
}

/** Sessions whose mix makes up the student's usual one. */
const USUAL_LANGUAGE_SESSIONS = 5;
/** Earlier sessions searched for a topic's last result. */
const EARLIER_SESSIONS = 30;
/** Sessions left "pending" (offline, failed) retried at one launch or reconnect. */
const RETRY_LEARNING = 3;
/** Turns before the first new one that the conversation learning call also reads, for what the student answered. */
const TALK_LEARN_LEAD_TURNS = 4;
/** Turns a conversation learning call reads at most (the newest). */
const TALK_LEARN_MAX_TURNS = 40;
/** Kinds a conversation can teach: never "hearing" (no report reads the student's words back to confirm one). */
const TALK_LEARNED_KINDS = LEARNED_MEMORY_KINDS.filter((k) => k !== "hearing");

const wordCount = (text: string): number => (text.match(/\S+/g) ?? []).length;

export type MemoryEngine = SessionController["memory"] & {
  /** Reads the owner's notes and preferences. */
  load(): Promise<void>;
  /** Whose notes these are: stamped on every new session, so learning and earlier results never cross owners. */
  owner(): string;
  /** "pending" or "skipped" for a session that has just stopped, depending on whether memory is on. */
  learningAtStop(): "pending" | "skipped";
  /** Learns from a session once its report is saved (no-op unless it is "pending"). Serialised, never rejects. */
  learnFrom(sessionId: string): Promise<void>;
  /**
   * Learns from the student's new turns in the session's conversation (Talk it through), when memory is on and they
   * said enough since last time. Serialised with session learning, never rejects.
   */
  learnFromTalk(sessionId: string): Promise<void>;
  /** Retries a few analysed sessions still waiting to be learned from. */
  retryPending(): Promise<void>;
  /** A deleted session takes the notes learned only from it. */
  forgetSession(sessionId: string): Promise<void>;
  /** What a request knows about the student; undefined when memory is off or knows nothing. */
  studentContext(sessionId: string | null, topics: readonly Pick<Topic, "id" | "title">[] | null): Promise<StudentContext | undefined>;
  /** The session's own stored mix (for a reopened report, whose segments are not on screen). */
  sessionLanguage(sessionId: string | null): Promise<LanguageProfile | undefined>;
};

export function createMemoryEngine(deps: MemoryDeps): MemoryEngine {
  const owner = deps.owner ?? DEVICE_OWNER;
  let snap: MemorySnapshot = { enabled: DEFAULT_MEMORY_PREFS.enabled, loaded: false, items: [], learning: {} };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<MemorySnapshot>): void => {
    snap = { ...snap, ...patch };
    for (const l of [...listeners]) l();
  };
  const setLearning = (sessionId: string, state: LearningState): void => set({ learning: { ...snap.learning, [sessionId]: state } });

  /** Every read-modify-write of the notes runs through this chain, in order. */
  let notesChain: Promise<unknown> = Promise.resolve();
  function withNotes<T>(fn: () => Promise<T>): Promise<T> {
    const run = notesChain.then(fn);
    notesChain = run.catch(() => undefined);
    return run;
  }
  /** Sessions are learned from one at a time (each answer merges into the notes the previous one left). */
  let learnChain: Promise<unknown> = Promise.resolve();
  /** Notes forgotten while a learning call was out: its answer must not bring them back. */
  const forgottenInFlight: Memory[] = [];
  let learningCalls = 0;
  /** Bumped by Forget everything: a learning answer that went out before it is thrown away. */
  let forgetAllEpoch = 0;
  /** Sessions recorded by this owner (an older session, from before owners were stamped, is the device's). */
  const mine = (r: SessionRecord): boolean => (r.owner ?? DEVICE_OWNER) === owner;

  async function write(change: MemoryChange): Promise<void> {
    if (change.put.length === 0 && change.remove.length === 0) return;
    await deps.memories.writeMemories(owner, change);
    set({ items: withChange(snap.items, change) });
  }

  const markLearning = (sessionId: string, learning: "done" | "skipped"): Promise<void> =>
    deps.repo.updateSession(sessionId, { learning }).catch((e: unknown) => deps.log("could not mark the session learned", e));

  async function learn(sessionId: string): Promise<void> {
    if (isSample(sessionId) || deps.isDeleted(sessionId)) return;
    await deps.settled();
    const record = await deps.repo.getSession(sessionId).catch(() => null);
    if (!record || record.learning !== "pending" || !mine(record)) return;
    if (!snap.enabled) return markLearning(sessionId, "skipped");
    const report = await deps.repo.getReport(sessionId).catch(() => null);
    if (!report) return; // not analysed yet: the report's save schedules this again
    if (report.status !== "complete") return markLearning(sessionId, "skipped");
    if (!deps.isOnline()) return setLearning(sessionId, "waiting");

    const segments = firstWords(await deps.repo.getSegments(sessionId).catch(() => []), LEARN_MAX_WORDS);
    setLearning(sessionId, "learning");
    learningCalls++;
    const epoch = forgetAllEpoch;
    try {
      const response = await deps.learn({
        level: record.level,
        segments,
        report,
        ...(record.language ? { language: record.language } : {}),
        memories: snap.items
          .slice(0, MAX_MEMORIES)
          .map(({ id, kind, text, source, sessionIds }) =>
            source === "learned" ? { id, kind, text, source, seen: Math.min(sessionIds.length, MAX_SEEN) } : { id, kind, text, source },
          ),
        kinds: [...LEARNED_MEMORY_KINDS],
      });
      const outcome = await withNotes(async (): Promise<"done" | "skipped" | "deleted"> => {
        if (deps.isDeleted(sessionId)) return "deleted";
        // Switched off, or Forget everything, while the call was out: nothing from it is kept.
        if (!snap.enabled || epoch !== forgetAllEpoch) return "skipped";
        const fresh = {
          ...response,
          observations: response.observations.filter(
            (o) => !forgottenInFlight.some((f) => f.id === o.sameAs || sameNote(f, o)),
          ),
        };
        const result = applyLearning(snap.items, fresh, sessionId, deps.now(), deps.randomId);
        await write(result);
        return "done";
      });
      if (outcome === "deleted") return;
      await markLearning(sessionId, outcome);
      setLearning(sessionId, "done");
    } catch (e) {
      deps.log("learning from a session failed", e);
      // A request the server refuses outright (too large, bad shape) will never succeed: stop retrying it.
      if ((e as { retryable?: unknown } | null)?.retryable === false) await markLearning(sessionId, "skipped");
      setLearning(sessionId, "failed");
    } finally {
      if (--learningCalls === 0) forgottenInFlight.length = 0;
    }
  }

  function learnFrom(sessionId: string): Promise<void> {
    const run = learnChain
      .then(() => learn(sessionId))
      .catch((e: unknown) => deps.log("learning from a session failed", e))
      .then(() => refreshUsualMix());
    learnChain = run;
    return run;
  }

  /** The conversation's student turns after `learnedUntil`, and the turns around them the learning call reads. */
  function newTalk(turns: readonly TalkTurn[], learnedUntil: number | undefined): { fresh: TalkTurn[]; context: TutorTurn[] } {
    const since = learnedUntil ?? -1;
    const fresh = turns.filter((t) => t.role === "student" && t.at > since);
    const first = fresh[0] ? turns.indexOf(fresh[0]) : turns.length;
    const context = turns
      .slice(Math.max(0, first - TALK_LEARN_LEAD_TURNS))
      .slice(-TALK_LEARN_MAX_TURNS)
      .map((t) => ({ role: t.role, text: t.text, ...(t.interrupted ? { interrupted: true } : {}) }));
    return { fresh, context };
  }

  async function learnTalk(sessionId: string): Promise<void> {
    const talk = deps.talk;
    if (!talk || deps.keepNothing || isSample(sessionId) || deps.isDeleted(sessionId) || !snap.enabled) return;
    const conversation = await talk.getConversation(sessionId).catch(() => null);
    if (!conversation || conversation.owner !== owner) return;
    const { fresh, context } = newTalk(conversation.turns, conversation.learnedUntil);
    // Too little said since last time: wait for more (nothing is marked, so it is read with the next turns).
    if (fresh.reduce((n, t) => n + wordCount(t.text), 0) < MIN_WORDS_FOR_ANALYSIS) return;
    const record = await deps.repo.getSession(sessionId).catch(() => null);
    const report = await deps.repo.getReport(sessionId).catch(() => null);
    if (!record || !mine(record) || !report || report.status !== "complete") return;
    if (!deps.isOnline()) return; // learned at the next close while online

    const segments: Segment[] = firstWords(fresh, LEARN_MAX_WORDS).map((t, i) => ({ id: `c${i}`, seq: i, text: t.text, startMs: 0, endMs: 0 }));
    const language = sumProfiles(fresh.map((t) => t.language ?? languageProfileOfText(t.text)));
    const until = Math.max(...fresh.map((t) => t.at));
    learningCalls++;
    const epoch = forgetAllEpoch;
    try {
      const response = await deps.learn({
        level: record.level,
        segments,
        report,
        ...(language.words > 0 ? { language } : {}),
        memories: snap.items
          .slice(0, MAX_MEMORIES)
          .map(({ id, kind, text, source, sessionIds }) =>
            source === "learned" ? { id, kind, text, source, seen: Math.min(sessionIds.length, MAX_SEEN) } : { id, kind, text, source },
          ),
        kinds: [...TALK_LEARNED_KINDS],
        conversation: context,
      });
      const kept = await withNotes(async (): Promise<boolean> => {
        // Deleted, switched off, or Forget everything while the call was out: nothing from it is kept.
        if (deps.isDeleted(sessionId) || !snap.enabled || epoch !== forgetAllEpoch) return false;
        const answer = {
          ...response,
          observations: response.observations.filter(
            (o) => o.kind !== "hearing" && !forgottenInFlight.some((f) => f.id === o.sameAs || sameNote(f, o)),
          ),
        };
        // Notes from the conversation carry its session's id: deleting the session forgets them too.
        await write(applyLearning(snap.items, answer, sessionId, deps.now(), deps.randomId));
        return true;
      });
      if (!kept) return;
      // Re-read before marking: the conversation may have grown while the call was out.
      const latest = await talk.getConversation(sessionId).catch(() => null);
      if (latest) await talk.saveConversation({ ...latest, learnedUntil: Math.max(latest.learnedUntil ?? 0, until) });
    } catch (e) {
      deps.log("learning from a conversation failed", e);
    } finally {
      if (--learningCalls === 0) forgottenInFlight.length = 0;
    }
  }

  function learnFromTalk(sessionId: string): Promise<void> {
    const run = learnChain.then(() => learnTalk(sessionId)).catch((e: unknown) => deps.log("learning from a conversation failed", e));
    learnChain = run;
    return run;
  }

  /** The student's usual mix (their last few sessions with enough speech, `exclude` left out) and how many made it. */
  function usualMix(records: readonly SessionRecord[], exclude: string | null): { profile?: LanguageProfile; sessions: number } {
    const recent = records
      .filter((r) => mine(r) && r.id !== exclude && r.language && r.language.words >= MIN_PROFILE_WORDS)
      .slice(0, USUAL_LANGUAGE_SESSIONS)
      .map((r) => r.language!);
    if (recent.length === 0) return { sessions: 0 };
    const merged = mergeProfiles(recent);
    return merged.words >= MIN_PROFILE_WORDS ? { profile: merged, sessions: recent.length } : { sessions: 0 };
  }
  const usualLanguage = (records: readonly SessionRecord[], exclude: string | null): LanguageProfile | undefined =>
    usualMix(records, exclude).profile;

  /** Re-reads the student's usual mix across their sessions, for the memory page. Never rejects. */
  async function refreshUsualMix(): Promise<void> {
    if (deps.keepNothing) return;
    const { profile, sessions } = usualMix(await listSessions(), null);
    const mix: UsualMix = { sessions, ...(profile ? { language: profile } : {}) };
    set({ usualMix: mix });
  }

  async function findEarlier(
    sessionId: string | null,
    topics: readonly Pick<Topic, "id" | "title">[],
    records: readonly SessionRecord[],
  ): Promise<Record<string, EarlierResult>> {
    if (isSample(sessionId) || topics.length === 0) return {};
    const before = records.find((r) => r.id === sessionId)?.startedAt ?? deps.now();
    const candidates = records
      .filter((r) => mine(r) && r.id !== sessionId && r.status === "analysed" && r.startedAt < before)
      .slice(0, EARLIER_SESSIONS);
    const found: Array<{ sessionId: string; startedAt: number; report: Report }> = [];
    for (const r of candidates) {
      const report = await deps.repo.getReport(r.id).catch(() => null);
      if (!report) continue;
      found.push({ sessionId: r.id, startedAt: r.startedAt, report });
      if (Object.keys(earlierResults(topics, found)).length === topics.length) break;
    }
    return earlierResults(topics, found);
  }

  const listSessions = (): Promise<SessionRecord[]> => deps.repo.listSessions().catch((): SessionRecord[] => []);

  return {
    owner: () => owner,

    async load() {
      const [prefs, notes] = await Promise.all([
        // Unreadable preferences count as off: a student who switched memory off is never learned from by mistake.
        deps.memories.getMemoryPrefs(owner).catch((): MemoryPrefs => ({ enabled: false })),
        deps.memories.listMemories(owner).catch((e: unknown) => {
          deps.log("could not read the notes", e);
          return [] as Memory[];
        }),
      ]);
      set({ enabled: deps.keepNothing ? false : prefs.enabled, items: deps.keepNothing ? [] : notes, loaded: true });
      // Only the memory page shows it: never hold the app's start for a read of every session.
      void refreshUsualMix();
    },

    learningAtStop: () => (snap.enabled ? "pending" : "skipped"),
    learnFrom,
    learnFromTalk,

    async retryPending() {
      if (!snap.enabled || !deps.isOnline()) return;
      const waiting = (await listSessions()).filter((r) => mine(r) && r.status === "analysed" && r.learning === "pending").slice(0, RETRY_LEARNING);
      // Oldest first, so the notes grow in the order the sessions happened.
      for (const r of waiting.reverse()) await learnFrom(r.id);
    },

    forgetSession: (sessionId) =>
      withNotes(async () => {
        await write(forgetSession(snap.items, sessionId, deps.now()));
      })
        .catch((e: unknown) => deps.log("could not forget the session's notes", e))
        .then(() => refreshUsualMix()),

    async studentContext(sessionId, topics) {
      if (!snap.enabled || isSample(sessionId)) return undefined;
      const memories = promptMemories(snap.items).slice(0, MAX_MEMORIES);
      const records = await listSessions();
      const usual = usualLanguage(records, sessionId);
      const history = topics?.length ? topicHistory(topics, await findEarlier(sessionId, topics, records), deps.now()) : [];
      if (memories.length === 0 && history.length === 0 && !usual) return undefined;
      return { memories, ...(history.length ? { history } : {}), ...(usual ? { usualLanguage: usual } : {}) };
    },

    async sessionLanguage(sessionId) {
      if (!sessionId) return undefined;
      return (await deps.repo.getSession(sessionId).catch(() => null))?.language;
    },

    // ---------------------------------------------------------------- SessionController.memory

    get: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async setEnabled(enabled) {
      if (deps.keepNothing) return;
      await deps.memories.saveMemoryPrefs(owner, { enabled });
      set({ enabled });
      if (enabled) await refreshUsualMix();
    },

    add: (input) =>
      withNotes(async () => {
        const text = input.replace(/\s+/g, " ").trim();
        if (!text) throw new Error("Write something first.");
        if (text.length > MEMORY_TEXT_MAX) throw new Error(`Keep it under ${MEMORY_TEXT_MAX} characters.`);
        if (snap.items.filter((m) => m.source === "student").length >= MAX_TOLD_MEMORIES) {
          throw new Error(`You can add up to ${MAX_TOLD_MEMORIES} of your own. Forget one to add another.`);
        }
        if (snap.items.some((m) => m.source === "student" && m.text.toLowerCase() === text.toLowerCase())) {
          throw new Error("Rewise already remembers that.");
        }
        const now = deps.now();
        const note: Memory = { id: deps.randomId(), kind: "told", text, source: "student", sessionIds: [], createdAt: now, updatedAt: now };
        await write({ put: [note], remove: [] });
      }),

    forget: (id) =>
      withNotes(async () => {
        const note = snap.items.find((m) => m.id === id);
        if (!note) return;
        if (learningCalls > 0) forgottenInFlight.push(note);
        await write({ put: [], remove: [id] });
      }),

    forgetAll: () =>
      withNotes(async () => {
        forgetAllEpoch++;
        await deps.memories.clearMemories(owner);
        set({ items: [] });
        // "Everything" includes what Rewise was about to learn from sessions already recorded.
        const waiting = (await listSessions()).filter((r) => mine(r) && r.learning === "pending");
        await Promise.all(waiting.map((r) => markLearning(r.id, "skipped")));
      }),

    async earlierResults(report) {
      return findEarlier(report.sessionId, report.topics, await listSessions());
    },
  };
}
