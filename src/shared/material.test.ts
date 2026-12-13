import { describe, expect, test } from "vitest";
import {
  MAX_MATERIAL_FACTS,
  MAX_MATERIALS,
  MaterialDigestSchema,
  combineMaterials,
  materialForRequest,
  materialParts,
  shareByTopic,
  shareFacts,
  shareOut,
  uniqueTopics,
  type MaterialDigest,
} from "./material";

const note = (name: string, facts = 1, extra: Partial<MaterialDigest> = {}): MaterialDigest => ({
  id: `m-${name}`,
  kind: "pdf",
  fileName: `${name}.pdf`,
  title: `${name} notes`,
  topics: [name],
  facts: Array.from({ length: facts }, (_, i) => ({ id: `f${i + 1}`, text: `${name} fact ${i + 1}`, topicHint: name })),
  pages: 2,
  ...extra,
});

describe("shareOut", () => {
  test("takes from every list in turn, then returns them list by list", () => {
    expect(shareOut([["a1", "a2", "a3"], ["b1"], ["c1", "c2"]], 4)).toEqual(["a1", "a2", "b1", "c1"]);
  });
  test("keeps everything that fits", () => {
    expect(shareOut([["a1"], ["b1", "b2"]], 10)).toEqual(["a1", "b1", "b2"]);
  });
  test("a long list gets the room the short ones leave", () => {
    expect(shareOut([["a1"], ["b1", "b2", "b3", "b4"]], 4)).toEqual(["a1", "b1", "b2", "b3"]);
  });
});

describe("sharing facts by topic (owner, 2026-12-13: a long PDF's respiration pages had no facts)", () => {
  const fact = (topicHint: string, n: number) => ({ text: `${topicHint} ${n}`, topicHint });
  const run = (topicHint: string, n: number) => Array.from({ length: n }, (_, i) => fact(topicHint, i + 1));

  test("shareByTopic keeps every topic, in the facts' own order, even when the first one fills the cap", () => {
    const facts = [...run("Photosynthesis", 100), ...run("Respiration", 25), ...run("1857", 19)];
    const kept = shareByTopic(facts, 80);
    expect(kept).toHaveLength(80);
    const count = (t: string) => kept.filter((f) => f.topicHint === t).length;
    expect([count("Photosynthesis"), count("Respiration"), count("1857")]).toEqual([36, 25, 19]);
    expect(kept.map((f) => facts.indexOf(f))).toEqual([...kept.map((f) => facts.indexOf(f))].sort((a, b) => a - b));
  });

  test("shareByTopic counts a topic written differently (case, spacing) as one, and keeps all that fit", () => {
    const facts = [fact("Light", 1), fact(" light ", 2), fact("Heat", 1)];
    expect(shareByTopic(facts, 2).map((f) => f.text)).toEqual(["Light 1", "Heat 1"]);
    expect(shareByTopic(facts, 10)).toEqual(facts);
    expect(shareByTopic(facts, 0)).toEqual([]);
  });

  test("shareFacts gives each list its fair share, and within it each topic", () => {
    const a = [...run("A1", 60), ...run("A2", 20)];
    const b = run("B", 80);
    const kept = shareFacts([a, b], 40);
    expect(kept.filter((f) => f.topicHint === "A1")).toHaveLength(10);
    expect(kept.filter((f) => f.topicHint === "A2")).toHaveLength(10);
    expect(kept.filter((f) => f.topicHint === "B")).toHaveLength(20);
  });
});

test("uniqueTopics drops repeats, ignoring case and spacing", () => {
  expect(uniqueTopics([["Photosynthesis", "Light"], ["photosynthesis ", "Stomata"]])).toEqual(["Photosynthesis", "Light", "Stomata"]);
});

describe("combineMaterials", () => {
  test("nothing attached is null; one note stays exactly as it was", () => {
    expect(combineMaterials([])).toBeNull();
    expect(combineMaterials([null, undefined])).toBeNull();
    const one = note("a", 3);
    expect(combineMaterials([null, one])).toBe(one);
  });

  test("several notes become one digest: each note kept as a part, the facts together and renumbered", () => {
    const both = combineMaterials([note("a", 2), note("b", 1, { kind: "link", url: "https://x.org/b", pages: null })])!;
    expect(MaterialDigestSchema.parse(both)).toEqual(both);
    expect(both.parts?.map((p) => p.id)).toEqual(["m-a", "m-b"]);
    expect(both.facts.map((f) => [f.id, f.text])).toEqual([["f1", "a fact 1"], ["f2", "a fact 2"], ["f3", "b fact 1"]]);
    expect(both.topics).toEqual(["a", "b"]);
    expect(both.pages).toBe(2);
    expect(both.fileName).toBe("a.pdf, b.pdf");
  });

  test("adding to a combined digest opens it up; the same upload counts once", () => {
    const two = combineMaterials([note("a"), note("b")]);
    const three = combineMaterials([two, note("c"), note("a")])!;
    expect(materialParts(three).map((p) => p.id)).toEqual(["m-a", "m-b", "m-c"]);
  });

  test(`keeps at most ${MAX_MATERIAL_FACTS} facts, a fair share from each note`, () => {
    const big = combineMaterials([note("a", 150), note("b", 150), note("c", 5)])!;
    expect(big.facts).toHaveLength(MAX_MATERIAL_FACTS);
    const from = (name: string) => big.facts.filter((f) => f.text.startsWith(`${name} `)).length;
    expect(from("c")).toBe(5);
    expect(Math.abs(from("a") - from("b"))).toBeLessThanOrEqual(1);
  });

  test("a note's later topics keep their share when several notes are combined", () => {
    const long = note("a", 0, {
      facts: [
        ...Array.from({ length: 140 }, (_, i) => ({ id: `p${i}`, text: `photosynthesis ${i}`, topicHint: "Photosynthesis" })),
        ...Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, text: `respiration ${i}`, topicHint: "Respiration" })),
      ],
    });
    const both = combineMaterials([long, note("b", 160)])!;
    expect(both.facts.filter((f) => f.topicHint === "Respiration")).toHaveLength(20);
    expect(both.facts.filter((f) => f.topicHint === "Photosynthesis")).toHaveLength(60);
  });

  test(`keeps at most ${MAX_MATERIALS} notes`, () => {
    const many = combineMaterials(Array.from({ length: MAX_MATERIALS + 3 }, (_, i) => note(`n${i}`)))!;
    expect(materialParts(many)).toHaveLength(MAX_MATERIALS);
  });

  test("removing parts down to one gives back that note alone", () => {
    const two = combineMaterials([note("a"), note("b")]);
    const left = combineMaterials(materialParts(two).filter((p) => p.id !== "m-a"))!;
    expect(left).toEqual(note("b"));
    expect(left.parts).toBeUndefined();
  });
});

describe("materialForRequest", () => {
  test("a single note is sent as it is", () => {
    const one = note("a", 2);
    expect(materialForRequest(one)).toBe(one);
    expect(materialForRequest(null)).toBeNull();
  });

  test("several notes are sent without each part's own facts, which are already in the digest's", () => {
    const sent = materialForRequest(combineMaterials([note("a", 2), note("b", 2)]))!;
    expect(sent.facts).toHaveLength(4);
    expect(sent.parts?.map((p) => p.facts)).toEqual([[], []]);
    expect(MaterialDigestSchema.parse(sent)).toEqual(sent);
  });
});
