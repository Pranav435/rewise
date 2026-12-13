import { describe, expect, test } from "vitest";
import {
  MAX_MATERIAL_FACTS,
  MAX_MATERIALS,
  MaterialDigestSchema,
  combineMaterials,
  materialForRequest,
  materialParts,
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
