import { describe, expect, test } from "vitest";
import { EchoGuard, TURN_END_MS, isBargeIn, isFillerOnly, isNoiseOnly, normWord, numberWords, talkWords, turnEndDelay } from "./turn-taking";

describe("EchoGuard", () => {
  const reply = new EchoGuard([
    "Chlorophyll absorbs the light energy for photosynthesis.",
    "क्लोरोफ़िल लाइट को absorb करता है।",
  ]);

  test("normalises words: case, punctuation, composed Indic letters with their vowel signs", () => {
    expect(normWord("Photosynthesis,")).toBe("photosynthesis");
    expect(normWord("“है।”")).toBe("है");
    expect(talkWords("  Hello,   WORLD! ")).toEqual(["hello", "world"]);
  });

  test("its own words, and ones misheard by a letter or two, are echo; other words are fresh", () => {
    expect(reply.isEcho("chlorophyll")).toBe(true);
    expect(reply.isEcho("chlorophil")).toBe(true); // 2 edits on a long word
    expect(reply.isEcho("chlorofill")).toBe(false); // 3 is too many
    expect(reply.isEcho("absorb")).toBe(true); // from the speech script line
    expect(reply.isEcho("absorbs")).toBe(true);
    expect(reply.isEcho("क्लोरोफ़िल")).toBe(true);
    expect(reply.isEcho("stomata")).toBe(false);
    expect(reply.isEcho("why")).toBe(false);
    // Short words get no slack: "the" is not "she".
    expect(reply.isEcho("she")).toBe(false);
  });

  test("fresh() keeps only what Rewise did not say", () => {
    expect(reply.fresh("chlorophyll absorbs the light but why green")).toEqual(["but", "why", "green"]);
  });

  test("strip() removes runs of Rewise's words, and a short run at the start, but keeps single shared words", () => {
    expect(reply.strip("the light energy for photosynthesis. Wait, why is it green?")).toBe("Wait, why is it green?");
    expect(reply.strip("energy for. but why")).toBe("but why");
    expect(reply.strip("why does chlorophyll look green")).toBe("why does chlorophyll look green");
    expect(reply.strip("chlorophyll absorbs the light")).toBe("");
  });
});

describe("isBargeIn", () => {
  const guard = new EchoGuard(["So the stomata are tiny pores on the leaf, and they open in the light."]);

  test("Rewise's own voice coming back never cuts it off", () => {
    expect(isBargeIn("so the stomata are tiny pores on the leaf", guard)).toBe(false);
    expect(isBargeIn("stomata are tiny pores", guard)).toBe(false);
  });

  test("listening noises do not cut it off", () => {
    expect(isBargeIn("haan", guard)).toBe(false);
    expect(isBargeIn("hmm okay", guard)).toBe(false);
    expect(isBargeIn("accha accha", guard)).toBe(false);
    expect(isBargeIn("हाँ", guard)).toBe(false);
  });

  test("two of the student's own words do, as does a stop word on its own", () => {
    expect(isBargeIn("but why", guard)).toBe(true);
    expect(isBargeIn("wait", guard)).toBe(true);
    expect(isBargeIn("ruko", guard)).toBe(true);
    expect(isBargeIn("रुको", guard)).toBe(true);
    expect(isBargeIn("stop stop", guard)).toBe(true);
  });

  test("a couple of slips in a long stretch of echo are not enough; four real words are", () => {
    expect(isBargeIn("so the stomata are tiny pores on the leaf and they open in the light kaise", guard)).toBe(false);
    expect(isBargeIn("so the stomata are tiny pores on the leaf and they open in the light kaise", guard)).toBe(false);
    expect(isBargeIn("so the stomata are tiny pores on the leaf but what about guard cells exactly", guard)).toBe(true);
  });

  test("a higher threshold after false alarms needs more words", () => {
    expect(isBargeIn("but why", guard, 4)).toBe(false);
    expect(isBargeIn("but why do they close", guard, 4)).toBe(true);
    expect(isBargeIn("wait", guard, 4)).toBe(true);
  });

  test("nothing heard is nothing", () => {
    expect(isBargeIn("", guard)).toBe(false);
    expect(isBargeIn(" ... ", guard)).toBe(false);
  });
});

describe("isFillerOnly", () => {
  test("a turn of fillers and listening noises is not a turn", () => {
    expect(isFillerOnly("")).toBe(true);
    expect(isFillerOnly("umm")).toBe(true);
    expect(isFillerOnly("haan okay")).toBe(true);
    expect(isFillerOnly("Hmm. Accha.")).toBe(true);
  });

  test("any real word makes it a turn", () => {
    expect(isFillerOnly("okay why")).toBe(false);
    expect(isFillerOnly("thank you")).toBe(false);
    expect(isFillerOnly("samjha")).toBe(false);
  });
});

describe("turnEndDelay", () => {
  test("shortest after a question, longest when the last word promises more", () => {
    expect(turnEndDelay("Why do stomata close at night?")).toBe(TURN_END_MS.question);
    expect(turnEndDelay("It reflects green, but why?")).toBe(TURN_END_MS.question);
    expect(turnEndDelay("I think chlorophyll is green because")).toBe(TURN_END_MS.trailing);
    expect(turnEndDelay("samajh nahi aaya ki")).toBe(TURN_END_MS.trailing);
    expect(turnEndDelay("matlab")).toBe(TURN_END_MS.trailing);
    expect(turnEndDelay("so the oxygen,")).toBe(TURN_END_MS.trailing);
    expect(turnEndDelay("The oxygen leaves through the stomata.")).toBe(TURN_END_MS.complete);
  });

  test("a very short start waits a little longer", () => {
    expect(turnEndDelay("okay so")).toBe(TURN_END_MS.trailing);
    expect(turnEndDelay("hello Rewise")).toBe(TURN_END_MS.short);
  });

  test("the order holds: question < complete < short < trailing", () => {
    expect(TURN_END_MS.question).toBeLessThan(TURN_END_MS.complete);
    expect(TURN_END_MS.complete).toBeLessThan(TURN_END_MS.short);
    expect(TURN_END_MS.short).toBeLessThan(TURN_END_MS.trailing);
  });
});

describe("numbers and letters read aloud", () => {
  test("numberWords says a number the way an English voice does", () => {
    expect(numberWords("0")).toBe("zero");
    expect(numberWords("7")).toBe("seven");
    expect(numberWords("25")).toBe("twenty five");
    expect(numberWords("100")).toBe("one hundred");
    expect(numberWords("1200")).toBe("one thousand two hundred");
    expect(numberWords("9.8")).toBe("nine point eight");
  });

  test("Rewise reading its own numbers and letters back never cuts it off", () => {
    const guard = new EchoGuard(["Water boils at 100 degrees, and pure water has a pH of 7."]);
    expect(guard.isEcho("hundred")).toBe(true);
    expect(isBargeIn("water boils at one hundred degrees and pure water has a p h of seven", guard)).toBe(false);
    expect(isBargeIn("c o two", new EchoGuard(["It needs carbon dioxide."]))).toBe(false);
    expect(isBargeIn("but why 100", guard)).toBe(true); // the student's own words still count
  });

  test("isNoiseOnly: hesitation only; an affirmation is more than noise", () => {
    expect(isNoiseOnly("umm")).toBe(true);
    expect(isNoiseOnly("hmm uh")).toBe(true);
    expect(isNoiseOnly("haan")).toBe(false);
    expect(isNoiseOnly("okay")).toBe(false);
  });
});
