import { describe, expect, it } from "vitest";
import { MAX_LEARNED_MEMORIES, MEMORY_TEXT_MAX, type Memory } from "@shared/memory";
import type { Report, Topic } from "@shared/report";
import {
  applyLearning,
  cleanNoteText,
  earlierResults,
  forgetSession,
  promptMemories,
  sameNote,
  sameTopic,
  topicHistory,
  withChange,
} from "./memory";

const note = (id: string, patch: Partial<Memory> = {}): Memory => ({
  id,
  kind: "explaining",
  text: `Note ${id}`,
  source: "learned",
  sessionIds: ["s-old"],
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

let n = 0;
const newId = () => `new-${++n}`;

describe("applyLearning", () => {
  it("adds new notes from the session and reports them as added", () => {
    const r = applyLearning([], { observations: [{ kind: "speaking", text: "You say basically a lot.", sameAs: null }], outdated: [] }, "s1", 100, newId);
    expect(r.memories).toHaveLength(1);
    expect(r.memories[0]).toMatchObject({ kind: "speaking", text: "You say basically a lot.", source: "learned", sessionIds: ["s1"], createdAt: 100, updatedAt: 100 });
    expect(r.added).toEqual([r.memories[0]!.id]);
    expect(r.put).toHaveLength(1);
    expect(r.remove).toEqual([]);
  });

  it("a note the session showed again gains the session and the sharper wording", () => {
    const r = applyLearning(
      [note("a", { text: "You use examples." })],
      { observations: [{ kind: "explaining", text: "You use cricket examples to explain forces.", sameAs: "a" }], outdated: [] },
      "s2",
      200,
      newId,
    );
    expect(r.memories[0]).toMatchObject({ id: "a", text: "You use cricket examples to explain forces.", sessionIds: ["s-old", "s2"], updatedAt: 200 });
    expect(r.reinforced).toEqual(["a"]);
    expect(r.added).toEqual([]);
  });

  it("the same session never counts twice (a re-analysed report)", () => {
    const r = applyLearning([note("a", { sessionIds: ["s1"] })], { observations: [{ kind: "explaining", text: "Note a", sameAs: "a" }], outdated: [] }, "s1", 5, newId);
    expect(r.memories[0]!.sessionIds).toEqual(["s1"]);
  });

  it("a near-duplicate without sameAs merges into the existing note instead of repeating it", () => {
    const r = applyLearning(
      [note("a", { kind: "interests", text: "You use cricket in your examples." })],
      { observations: [{ kind: "interests", text: "You use cricket in examples.", sameAs: null }], outdated: [] },
      "s2",
      9,
      newId,
    );
    expect(r.memories).toHaveLength(1);
    expect(r.reinforced).toEqual(["a"]);
  });

  it("deletes outdated learned notes but never the student's own", () => {
    const r = applyLearning(
      [note("a"), note("b", { kind: "told", source: "student", sessionIds: [] })],
      { observations: [], outdated: ["a", "b", "missing"] },
      "s2",
      9,
      newId,
    );
    expect(r.memories.map((m) => m.id)).toEqual(["b"]);
    expect(r.remove).toEqual(["a"]);
  });

  it("never rewrites a student's note through sameAs, and skips repeating what the student already said", () => {
    const told = note("t", { kind: "told", source: "student", sessionIds: [], text: "I am preparing for the Class 10 boards." });
    const r = applyLearning(
      [told],
      {
        observations: [
          { kind: "studying", text: "You are preparing for the Class 10 boards.", sameAs: "t" },
          { kind: "studying", text: "You study biology most evenings with flashcards.", sameAs: null },
        ],
        outdated: [],
      },
      "s2",
      9,
      newId,
    );
    expect(r.memories.find((m) => m.id === "t")).toEqual(told);
    expect(r.memories.map((m) => m.text)).toContain("You study biology most evenings with flashcards.");
    expect(r.memories.map((m) => m.text)).not.toContain("You are preparing for the Class 10 boards.");
  });

  it("caps learned notes, dropping the least-seen and oldest first, never one this session touched", () => {
    const full = Array.from({ length: MAX_LEARNED_MEMORIES }, (_, i) =>
      note(`m${i}`, { text: `Distinct habit number ${i} about tables ${i}`, updatedAt: 10 + i, sessionIds: i === 0 ? ["x", "y"] : ["x"] }),
    );
    const r = applyLearning(full, { observations: [{ kind: "strengths", text: "You give the reason behind each step.", sameAs: null }], outdated: [] }, "s9", 999, newId);
    const learned = r.memories.filter((m) => m.source === "learned");
    expect(learned).toHaveLength(MAX_LEARNED_MEMORIES);
    expect(r.remove).toEqual(["m1"]); // seen once and oldest; m0 was seen twice
    expect(r.memories.some((m) => m.text === "You give the reason behind each step.")).toBe(true);
  });

  it("cuts an over-long note at a word", () => {
    const long = `You ${"explain everything very carefully ".repeat(10)}`;
    const r = applyLearning([], { observations: [{ kind: "explaining", text: long.slice(0, MEMORY_TEXT_MAX), sameAs: null }], outdated: [] }, "s", 1, newId);
    expect(r.memories[0]!.text.length).toBeLessThanOrEqual(MEMORY_TEXT_MAX);
    expect(cleanNoteText(long).endsWith("…")).toBe(true);
    expect(cleanNoteText(long).length).toBeLessThanOrEqual(MEMORY_TEXT_MAX);
  });
});

describe("forgetSession", () => {
  it("removes the session's id, deletes learned notes left with none, keeps the student's notes", () => {
    const change = forgetSession(
      [note("only", { sessionIds: ["s1"] }), note("both", { sessionIds: ["s1", "s2"] }), note("other", { sessionIds: ["s2"] })],
      "s1",
      50,
    );
    expect(change.remove).toEqual(["only"]);
    expect(change.put).toEqual([expect.objectContaining({ id: "both", sessionIds: ["s2"], updatedAt: 50 })]);
  });

  it("withChange applies a change, newest first", () => {
    const after = withChange([note("a", { updatedAt: 1 }), note("b", { updatedAt: 2 })], { put: [note("c", { updatedAt: 3 })], remove: ["a"] });
    expect(after.map((m) => m.id)).toEqual(["c", "b"]);
  });
});

describe("promptMemories", () => {
  it("puts the student's own notes first, then the most-seen learned notes", () => {
    const out = promptMemories([
      note("once", { sessionIds: ["a"], updatedAt: 9, text: "once" }),
      note("thrice", { sessionIds: ["a", "b", "c"], updatedAt: 1, text: "thrice" }),
      note("mine", { kind: "told", source: "student", sessionIds: [], text: "mine" }),
    ]);
    expect(out.map((m) => m.text)).toEqual(["mine", "thrice", "once"]);
    // The student's own note carries no count; a learned note says how many sessions showed it.
    expect(Object.keys(out[0]!)).toEqual(["kind", "text"]);
    expect(out.slice(1).map((m) => m.seen)).toEqual([3, 1]);
  });
});

describe("sameNote and sameTopic", () => {
  it("sameNote needs the same kind and nearly the same words", () => {
    expect(sameNote({ kind: "speaking", text: "You say basically a lot" }, { kind: "speaking", text: "You say 'basically' a lot." })).toBe(true);
    expect(sameNote({ kind: "speaking", text: "You say basically a lot" }, { kind: "explaining", text: "You say basically a lot" })).toBe(false);
    expect(sameNote({ kind: "speaking", text: "You say basically a lot" }, { kind: "speaking", text: "You talk formally and slowly" })).toBe(false);
  });

  it.each([
    ["Photosynthesis", "photosynthesis", true],
    ["Photosynthesis", "Photosynthesis in plants", true],
    ["Law of Demand", "Demand", true],
    ["Acids and Bases", "Acid and base", true],
    ["Photosynthesis", "Respiration", false],
    ["Newton's first law", "Newton's third law", false],
    ["", "Photosynthesis", false],
  ])("sameTopic(%s, %s) is %s", (a, b, want) => {
    expect(sameTopic(a, b)).toBe(want);
  });
});

const kp = (statement: string, verdict: Topic["keyPoints"][number]["verdict"]): Topic["keyPoints"][number] => ({
  id: statement,
  statement,
  importance: "core",
  verdict,
  evidence: verdict === "missed" ? null : "they said",
  correction: verdict === "wrong" ? "fix" : null,
  source: "general",
});
const reportWith = (sessionId: string, title: string, band: Topic["band"], keyPoints: Topic["keyPoints"], status: Report["status"] = "complete"): Report => ({
  sessionId,
  status,
  durationMs: 1,
  gaps: [],
  doubts: [],
  topics: [{ id: "t1", title, keyPoints, meter: 0.5, band }],
});

describe("earlierResults and topicHistory", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  const day = 86_400_000;
  const earlier = [
    { sessionId: "new", startedAt: now - 2 * day, report: reportWith("new", "Photosynthesis in plants", 1, [kp("Chlorophyll absorbs light.", "missed"), kp("Oxygen leaves via stomata.", "wrong"), kp("Glucose is made.", "solid")]) },
    { sessionId: "old", startedAt: now - 9 * day, report: reportWith("old", "Photosynthesis", 0, [kp("Old point.", "missed")]) },
    { sessionId: "bad", startedAt: now - 1 * day, report: reportWith("bad", "Photosynthesis", 3, [kp("x", "solid")], "insufficient") },
  ];
  const topics = [
    { id: "a", title: "Photosynthesis" },
    { id: "b", title: "Respiration" },
  ];

  it("takes the newest complete earlier result per topic, missed and partial together", () => {
    const sorted = [earlier[2]!, earlier[0]!, earlier[1]!];
    const r = earlierResults(topics, sorted);
    expect(r.a).toEqual({ sessionId: "new", startedAt: now - 2 * day, band: 1, missed: ["Chlorophyll absorbs light."], wrong: ["Oxygen leaves via stomata."] });
    expect(r.b).toBeUndefined();
  });

  it("turns results into prompt history with days ago", () => {
    const h = topicHistory(topics, earlierResults(topics, earlier), now);
    expect(h).toEqual([{ topic: "Photosynthesis", daysAgo: 2, missed: ["Chlorophyll absorbs light."], wrong: ["Oxygen leaves via stomata."] }]);
  });
});
