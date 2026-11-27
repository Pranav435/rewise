import { expect, test } from "vitest";
import { parsePractice, questionsOnly } from "./practice";

const TEXT = `1. Which pigment absorbs light?
Answer: Chlorophyll.

2. Why green parts?
Answer: Only they hold chlorophyll,
which absorbs light.
3. Name the gas.
Answer: Carbon dioxide.`;

test("parses numbered questions with answers, including wrapped lines", () => {
  expect(parsePractice(TEXT)).toEqual([
    { question: "Which pigment absorbs light?", answer: "Chlorophyll." },
    {
      question: "Why green parts?",
      answer: "Only they hold chlorophyll, which absorbs light.",
    },
    { question: "Name the gas.", answer: "Carbon dioxide." },
  ]);
});

test("returns null for text it cannot parse", () => {
  expect(parsePractice("Just some prose with no numbering.")).toBeNull();
  expect(parsePractice("1. A question with no answer")).toBeNull();
  expect(parsePractice("")).toBeNull();
});

test("questionsOnly hides answers while streaming", () => {
  const out = questionsOnly(TEXT);
  expect(out).toContain("Which pigment absorbs light?");
  expect(out).not.toMatch(/Chlorophyll\.|Answer/);
  expect(out).not.toContain("which absorbs light.");
});
