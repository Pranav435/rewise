import { expect, test } from "vitest";
import { onlyTypes, parsePractice, questionsOnly } from "./practice";

const TEXT = `1. Which pigment absorbs light?
Answer: Chlorophyll.

2. Why green parts?
Answer: Only they hold chlorophyll,
which absorbs light.
3. Name the gas.
Answer: Carbon dioxide.`;

test("parses numbered questions with answers, including wrapped lines", () => {
  const short = { type: "short", options: [], why: "", keyWords: "" };
  expect(parsePractice(TEXT)).toEqual([
    { ...short, question: "Which pigment absorbs light?", answer: "Chlorophyll." },
    {
      ...short,
      question: "Why green parts?",
      answer: "Only they hold chlorophyll, which absorbs light.",
    },
    { ...short, question: "Name the gas.", answer: "Carbon dioxide." },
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

const TAGGED = `1. [MCQ] Which pigment absorbs light?
A) Haemoglobin
B) Chlorophyll
C) Melanin
D) Keratin
Answer: B
Why: Chlorophyll is in the chloroplasts.

2. [TRUE-FALSE] Roots carry out photosynthesis.
Answer: False
Why: Roots have no chlorophyll.

3. [FILL] Gases pass through pores called ____.
Answer: stomata / stoma
Why: Stomata are the leaf's pores.

4. [SHORT] Name the gas plants take in.
Answer: Carbon dioxide.

5. [LONG] Explain why leaves are green.
Answer: They hold chlorophyll,
which reflects green light.
Key words: chlorophyll; green light / green
Why: Chlorophyll absorbs red and blue.`;

test("parses tagged questions of every type, with options, answers and reasons", () => {
  const items = parsePractice(TAGGED)!;
  expect(items.map((i) => i.type)).toEqual(["mcq", "true-false", "fill-blank", "short", "long"]);
  expect(items[0]).toEqual({
    type: "mcq",
    question: "Which pigment absorbs light?",
    options: ["Haemoglobin", "Chlorophyll", "Melanin", "Keratin"],
    answer: "1",
    why: "Chlorophyll is in the chloroplasts.",
    keyWords: "",
  });
  expect(items[1]).toMatchObject({ answer: "false", why: "Roots have no chlorophyll." });
  expect(items[2]).toMatchObject({ question: "Gases pass through pores called ____.", answer: "stomata / stoma" });
  expect(items[3]).toMatchObject({ answer: "Carbon dioxide.", why: "" });
  expect(items[4]).toMatchObject({
    answer: "They hold chlorophyll, which reflects green light.",
    keyWords: "chlorophyll; green light / green",
    why: "Chlorophyll absorbs red and blue.",
  });
});

test("a choice question answered by its option's text still finds the option; a broken one becomes short answer", () => {
  const byText = parsePractice("1. [MCQ] Which?\nA) Oxygen\nB) Carbon dioxide\nAnswer: Carbon dioxide")!;
  expect(byText[0]).toMatchObject({ type: "mcq", answer: "1" });
  const noOptions = parsePractice("1. [MCQ] Which gas?\nAnswer: B\n2. [TRUE-FALSE] Sky is green.\nAnswer: Nope")!;
  expect(noOptions.map((i) => i.type)).toEqual(["short", "short"]);
});

test("onlyTypes keeps the asked-for types, or everything when none came back", () => {
  const items = parsePractice(TAGGED)!;
  expect(onlyTypes(items, ["mcq", "long"]).map((i) => i.type)).toEqual(["mcq", "long"]);
  expect(onlyTypes(items.slice(0, 1), ["long"])).toHaveLength(1);
  expect(onlyTypes(items, null)).toHaveLength(5);
});

test("questionsOnly hides reasons and type tags while streaming", () => {
  const out = questionsOnly(TAGGED);
  expect(out).toContain("1. Which pigment absorbs light?");
  expect(out).toContain("B) Chlorophyll");
  expect(out).not.toMatch(/\[MCQ\]|Why:|Answer|Key words/);
});
