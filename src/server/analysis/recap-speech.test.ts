import { describe, expect, test } from "vitest";
import { isFaithfulRespelling, recapSpeechScript, recapVoice } from "./pipeline";
import { scriptedLlm } from "./test-helpers";

const HINGLISH = [
  ["Chalo, aaj ke session ka chhota sa recap.", "Ye core idea tumhe pakka aata hai, badhiya."],
  ["Chlorophyll leaves ke chloroplasts mein green pigment hota hai."],
];
const ENGLISH = [["You explained photosynthesis well.", "Revise chlorophyll and the stomata next."]];

describe("recapVoice", () => {
  test("Hindi in the text means the Hindi voice and a Devanagari script", () => {
    expect(recapVoice({ paragraphs: HINGLISH })).toEqual({ lang: "hi", transliterate: true });
  });
  test("English text is read in English unless the student spoke mostly another Latin-script language", () => {
    expect(recapVoice({ paragraphs: ENGLISH })).toEqual({ lang: "en", transliterate: false });
    expect(recapVoice({ paragraphs: ENGLISH, language: { words: 50, mix: [{ lang: "es", share: 0.8 }, { lang: "en", share: 0.2 }] } })).toEqual({
      lang: "es",
      transliterate: false,
    });
    expect(recapVoice({ paragraphs: ENGLISH, language: { words: 50, mix: [{ lang: "xx", share: 1 }] } }).lang).toBe("en");
  });
});

describe("isFaithfulRespelling", () => {
  test("accepts Hindi re-spelled in Devanagari with the English kept", () => {
    expect(isFaithfulRespelling("Ye core idea tumhe pakka aata hai.", "ये core idea तुम्हें पक्का आता है.")).toBe(true);
  });
  test("refuses added English words, a ballooned sentence and an empty one", () => {
    expect(isFaithfulRespelling("Ye core idea hai.", "ये core idea है, which is very important.")).toBe(false);
    expect(isFaithfulRespelling("Haan.", "हाँ, ".repeat(30))).toBe(false);
    expect(isFaithfulRespelling("Haan.", " ")).toBe(false);
  });
});

describe("recapSpeechScript", () => {
  test("English needs no model call", async () => {
    const llm = scriptedLlm(() => {
      throw new Error("not called");
    });
    expect(await recapSpeechScript({ paragraphs: ENGLISH }, { llm, retryDelayMs: 0 })).toEqual({ lang: "en", paragraphs: ENGLISH });
    expect(llm.calls).toHaveLength(0);
  });

  test("rewrites each paragraph, keeping a paragraph whose rewrite does not line up and a sentence that is not faithful", async () => {
    const llm = scriptedLlm((req) => {
      const text = JSON.stringify(req.content);
      if (text.includes("Chalo")) return { sentences: ["चलो, आज के session का छोटा सा recap.", "This is a translation, not a respelling."] };
      return { sentences: ["one", "too many"] };
    });
    const out = await recapSpeechScript({ paragraphs: HINGLISH }, { llm, retryDelayMs: 0 });
    expect(out.lang).toBe("hi");
    expect(out.paragraphs).toEqual([["चलो, आज के session का छोटा सा recap.", HINGLISH[0]![1]], HINGLISH[1]]);
    expect(llm.calls.map((c) => c.purpose)).toEqual(["speech", "speech"]);
  });

  test("a failed paragraph keeps its text; the others are still rewritten", async () => {
    const llm = scriptedLlm((req) => {
      if (JSON.stringify(req.content).includes("Chlorophyll")) throw new Error("model down");
      return { sentences: ["चलो, आज के session का छोटा सा recap.", "ये core idea तुम्हें पक्का आता है, बढ़िया."] };
    });
    const out = await recapSpeechScript({ paragraphs: HINGLISH }, { llm, retryDelayMs: 0, log: () => undefined });
    expect(out.paragraphs[0]).toEqual(["चलो, आज के session का छोटा सा recap.", "ये core idea तुम्हें पक्का आता है, बढ़िया."]);
    expect(out.paragraphs[1]).toEqual(HINGLISH[1]);
  });
});
