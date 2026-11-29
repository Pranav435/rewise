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
    expect(recapVoice({ paragraphs: HINGLISH })).toEqual({ lang: "hi", script: "Devanagari" });
  });
  test("a voice with its own script rewrites only when there are Latin-script words to re-spell", () => {
    const tamil = { words: 60, mix: [{ lang: "ta", share: 0.9 }, { lang: "en", share: 0.1 }] };
    expect(recapVoice({ paragraphs: [["Photosynthesis ஒளிச்சேர்க்கை ஆகும்."]], language: tamil })).toEqual({ lang: "ta", script: "Tamil" });
    expect(recapVoice({ paragraphs: [["இது ஒளிச்சேர்க்கை ஆகும்."]], language: tamil })).toEqual({ lang: "ta", script: null });
  });
  test("a Romanised recap for a student who mixes another Indian language with English gets that language's voice", () => {
    const tanglish = [["Nee core idea-va correct-a explain panna, aana chlorophyll-oda role miss aayiduchu."]];
    for (const lang of ["bn", "mr", "gu", "ta", "te", "kn"]) {
      const language = { words: 60, mix: [{ lang: "en", share: 0.6 }, { lang, share: 0.4 }] };
      expect(recapVoice({ paragraphs: tanglish, language }).lang).toBe(lang);
    }
    expect(recapVoice({ paragraphs: tanglish, language: { words: 60, mix: [{ lang: "en", share: 0.6 }, { lang: "ta", share: 0.4 }] } }).script).toBe("Tamil");
  });
  test("Romanised Marathi that looks like Hindi to the text goes to the Marathi voice when the student spoke Marathi", () => {
    const marathi = [["Tu core idea barobar explain kelas, pan ki chlorophyll cha role nahi aala, ka te lakshat thev."]];
    const language = { words: 60, mix: [{ lang: "mr", share: 0.55 }, { lang: "en", share: 0.45 }] };
    expect(recapVoice({ paragraphs: marathi, language })).toEqual({ lang: "mr", script: "Devanagari" });
  });
  test("a sliver of Urdu script in an English session keeps the English voice", () => {
    const language = { words: 60, mix: [{ lang: "en", share: 0.9 }, { lang: "ur", share: 0.1 }] };
    expect(recapVoice({ paragraphs: ENGLISH, language })).toEqual({ lang: "en", script: null });
  });
  test("a Hinglish student's all-English recap is still read by the English voice", () => {
    const language = { words: 60, mix: [{ lang: "en", share: 0.6 }, { lang: "hi", share: 0.4 }] };
    expect(recapVoice({ paragraphs: ENGLISH, language })).toEqual({ lang: "en", script: null });
  });
  test("English text is read in English unless the student spoke mostly another Latin-script language", () => {
    expect(recapVoice({ paragraphs: ENGLISH })).toEqual({ lang: "en", script: null });
    expect(recapVoice({ paragraphs: ENGLISH, language: { words: 50, mix: [{ lang: "es", share: 0.8 }, { lang: "en", share: 0.2 }] } })).toEqual({
      lang: "es",
      script: null,
    });
    expect(recapVoice({ paragraphs: ENGLISH, language: { words: 50, mix: [{ lang: "xx", share: 1 }] } }).lang).toBe("en");
  });
});

describe("isFaithfulRespelling", () => {
  test("accepts the whole sentence re-spelled in Devanagari, English terms included", () => {
    expect(isFaithfulRespelling("Ye core idea tumhe pakka aata hai.", "ये कोर आइडिया तुम्हें पक्का आता है.")).toBe(true);
    expect(isFaithfulRespelling("Plant carbon dioxide aur paani se glucose banata hai.", "प्लांट कार्बन डाइऑक्साइड और पानी से ग्लूकोज़ बनाता है.")).toBe(true);
    expect(isFaithfulRespelling("Ye core idea hai.", "ये core idea है.")).toBe(true); // English kept as it was
  });
  test("refuses a translation, an added explanation, new English words, a ballooned sentence and an empty one", () => {
    expect(isFaithfulRespelling("Tumne photosynthesis explain kiya, aur shuruaat bilkul sahi thi.", "तुमने प्रकाश संश्लेषण समझाया.")).toBe(false);
    expect(isFaithfulRespelling("Ye core idea hai.", "ये कोर आइडिया है, जो बहुत ज़रूरी है और हमेशा याद रखना चाहिए.")).toBe(false);
    expect(isFaithfulRespelling("Ye core idea tumhe pakka aata hai.", "This core idea is something you know well.")).toBe(false);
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
    const systems: string[] = [];
    const llm = scriptedLlm((req) => {
      systems.push(req.system);
      const text = JSON.stringify(req.content);
      if (text.includes("Chalo")) return { sentences: ["चलो, आज के सेशन का छोटा सा रीकैप.", "This is a translation, not a respelling."] };
      return { sentences: ["one", "too many"] };
    });
    const out = await recapSpeechScript({ paragraphs: HINGLISH }, { llm, retryDelayMs: 0 });
    expect(out.lang).toBe("hi");
    expect(out.paragraphs).toEqual([["चलो, आज के सेशन का छोटा सा रीकैप.", HINGLISH[0]![1]], HINGLISH[1]]);
    expect(llm.calls.map((c) => c.purpose)).toEqual(["speech", "speech"]);
    expect(systems[0]).toContain("Hindi text-to-speech voice");
    expect(systems[0]).toContain("Write every word in Devanagari");
  });

  test("a failed paragraph keeps its text; the others are still rewritten", async () => {
    const llm = scriptedLlm((req) => {
      if (JSON.stringify(req.content).includes("Chlorophyll")) throw new Error("model down");
      return { sentences: ["चलो, आज के सेशन का छोटा सा रीकैप.", "ये कोर आइडिया तुम्हें पक्का आता है, बढ़िया."] };
    });
    const out = await recapSpeechScript({ paragraphs: HINGLISH }, { llm, retryDelayMs: 0, log: () => undefined });
    expect(out.paragraphs[0]).toEqual(["चलो, आज के सेशन का छोटा सा रीकैप.", "ये कोर आइडिया तुम्हें पक्का आता है, बढ़िया."]);
    expect(out.paragraphs[1]).toEqual(HINGLISH[1]);
  });
});
