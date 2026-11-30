import { expect, test } from "vitest";
import { blankMatches, normaliseAnswer, overlapCheck, writtenRight } from "./practice";

test("normaliseAnswer drops case, punctuation, accents and articles", () => {
  expect(normaliseAnswer("  The Chlorophyll. ")).toBe("chlorophyll");
  expect(normaliseAnswer("Café")).toBe("cafe");
});

test("blankMatches any accepted wording, and singular or plural", () => {
  expect(blankMatches("Stomata", "stomata / stoma")).toBe(true);
  expect(blankMatches("stoma", "stomata / stoma")).toBe(true);
  expect(blankMatches("the chloroplasts", "chloroplast")).toBe(true);
  expect(blankMatches("CO2", "carbon dioxide or CO2")).toBe(true);
  expect(blankMatches("oxygen", "carbon dioxide")).toBe(false);
  expect(blankMatches("  ", "carbon dioxide")).toBe(false);
});

test("overlapCheck grades by the model answer's content words", () => {
  const model = "Only the green parts contain chlorophyll, which absorbs light energy.";
  expect(overlapCheck("green parts contain chlorophyll that absorbs light energy", model).verdict).toBe("correct");
  expect(overlapCheck("the green bits have chlorophyll", model).verdict).toBe("partly");
  expect(overlapCheck("I don't know", model).verdict).toBe("wrong");
});

test("writtenRight confirms an answer with every key word, in any of its wordings", () => {
  const model = "Only the green parts contain chlorophyll, which absorbs the light energy that drives photosynthesis.";
  const keys = "chlorophyll; light / sunlight";
  expect(writtenRight("green bits have chlorophyll which takes in sunlight", model, keys)).toBe(true);
  expect(writtenRight("Chlorophyll absorbs LIGHT.", model, keys)).toBe(true);
  // A key word missing, or a "not" the model answer does not have: Rewise decides.
  expect(writtenRight("because of chlorophyll", model, keys)).toBe(false);
  expect(writtenRight("chlorophyll does not need light", model, keys)).toBe(false);
  expect(writtenRight("", model, keys)).toBe(false);
});

test("writtenRight keeps whole words, folds plurals, and leaves lists of guesses to Rewise", () => {
  expect(writtenRight("the leaf cells", "Leaf cells.", "cell")).toBe(true);
  expect(writtenRight("cellular", "Leaf cells.", "cell")).toBe(false);
  expect(writtenRight("CO2", "Carbon dioxide.", "carbon dioxide / CO2")).toBe(true);
  const guesses = "oxygen nitrogen hydrogen helium argon neon carbon dioxide water steam smoke dust air";
  expect(writtenRight(guesses, "Carbon dioxide.", "carbon dioxide")).toBe(false);
});

test("writtenRight without key words needs every word of a short model answer", () => {
  expect(writtenRight("carbon dioxide", "Carbon dioxide.", "")).toBe(true);
  expect(writtenRight("stomata", "Through the stomata.", "")).toBe(true);
  expect(writtenRight("carbon", "Carbon dioxide.", "")).toBe(false);
  expect(writtenRight("it makes food", "Plants make glucose from carbon dioxide and water using light.", "")).toBe(false);
});
