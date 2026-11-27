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

test("tolerates Q1., bold numbers, 1), 1.Text, Devanagari digits and answer variants", () => {
  const text = `Q1. First?
**Answer:** One.
**2.** Second?
Ans: Two.
3)Third?
उत्तर: Three.
४. Fourth?
Answer - Four.`;
  expect(parsePractice(text)?.map((i) => i.answer)).toEqual([
    "One.",
    "Two.",
    "Three.",
    "Four.",
  ]);
});

test("requires sequential numbering, otherwise falls back", () => {
  expect(parsePractice("1. A?\nAnswer: a\n3. C?\nAnswer: c")).toBeNull();
  expect(parsePractice("2. A?\nAnswer: a")).toBeNull();
});

test("questionsOnly hides answer variants", () => {
  expect(questionsOnly("1. Q?\nAns: secret\n2. R?\nउत्तर: hidden")).toBe(
    "1. Q?\n2. R?",
  );
});
