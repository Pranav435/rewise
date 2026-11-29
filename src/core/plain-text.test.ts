import { describe, expect, it } from "vitest";
import { PlainTextFilter, toPlainText } from "./plain-text";

/** Feeds the text one character at a time: the worst case for markers split across chunks. */
function byChar(text: string): string {
  const filter = new PlainTextFilter();
  let out = "";
  for (const ch of text) out += filter.push(ch);
  return out + filter.flush();
}

describe("toPlainText", () => {
  it.each([
    ["**Chlorophyll** traps sunlight.", "Chlorophyll traps sunlight."],
    ["Yaad rakho: **chlorophyll green hota hai**.", "Yaad rakho: chlorophyll green hota hai."],
    ["The *stomata* open in light.", "The stomata open in light."],
    ["***Very*** important.", "Very important."],
    ["Write `CO2` as carbon dioxide.", "Write CO2 as carbon dioxide."],
    ["## Gap fix\nPlants need light.", "Gap fix\nPlants need light."],
    ["# Recap\n\n### Topic one\nText.", "Recap\n\nTopic one\nText."],
    ["* one\n* two\n+ three", "- one\n- two\n- three"],
    ["Intro:\n  * indented", "Intro:\n  - indented"],
    ["(**water**) and \"*light*\"", "(water) and \"light\""],
  ])("strips markdown from %j", (input, expected) => {
    expect(toPlainText(input)).toBe(expected);
    expect(byChar(input)).toBe(expected);
  });

  it.each([
    "2 * 3 = 6",
    "2*3 = 6 and a*b",
    "1. The ____ is the powerhouse of the cell.\nAnswer: mitochondria",
    "C# is a language; #1 rank",
    "- already a dash list",
    "प्रकाश संश्लेषण में पौधे भोजन बनाते हैं।",
    "Plain sentence. Another one!",
  ])("leaves %j alone", (input) => {
    expect(toPlainText(input)).toBe(input);
    expect(byChar(input)).toBe(input);
  });

  it("joins a bold marker split across chunks", () => {
    const filter = new PlainTextFilter();
    const parts = ["The *", "*key", " idea*", "* is light."].map((c) => filter.push(c));
    expect(parts.join("") + filter.flush()).toBe("The key idea is light.");
  });

  it("holds back only what might be a marker, so text still streams", () => {
    const filter = new PlainTextFilter();
    expect(filter.push("Plants make food")).toBe("Plants make food");
    expect(filter.push(" with **")).toBe(" with ");
    expect(filter.push("light**")).toBe("light");
    expect(filter.flush()).toBe("");
  });

  it("starts fresh after reset", () => {
    const filter = new PlainTextFilter();
    filter.push("half a line *");
    filter.reset();
    expect(filter.push("# Title\nBody") + filter.flush()).toBe("Title\nBody");
  });
});
