import { expect, test } from "vitest";
import { displayGaps, topicNamesLine } from "./gaps";

test("drops gaps shorter than 3 s", () => {
  expect(displayGaps([{ fromMs: 3100, toMs: 3400 }, { fromMs: 0, toMs: 2999 }])).toEqual([]);
});

test("rounds from down and to up so they differ", () => {
  expect(displayGaps([{ fromMs: 190_400, toMs: 193_600 }])).toEqual([{ fromMs: 190_000, toMs: 194_000 }]);
});

test("merges gaps that touch after rounding", () => {
  expect(
    displayGaps([
      { fromMs: 10_200, toMs: 14_100 },
      { fromMs: 15_000, toMs: 19_000 },
      { fromMs: 40_000, toMs: 44_000 },
    ]),
  ).toEqual([{ fromMs: 10_000, toMs: 19_000 }, { fromMs: 40_000, toMs: 44_000 }]);
});

test("topic names line only for two or more topics", () => {
  expect(topicNamesLine([{ title: "A" }])).toBe("");
  expect(topicNamesLine([{ title: "A" }, { title: "B" }])).toBe("A · B");
});
