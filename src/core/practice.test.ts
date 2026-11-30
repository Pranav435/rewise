import { expect, test } from "vitest";
import { blankMatches, normaliseAnswer, overlapCheck } from "./practice";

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
