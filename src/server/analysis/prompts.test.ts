import { describe, expect, test } from "vitest";
import type { ResourceRequest } from "@shared/api";
import type { Topic } from "@shared/report";
import { languageProfileOfText } from "../../core/language";
import { toJsonSchema } from "../llm/json-schema";
import { PracticeCheckOutputSchema, TopicOutputSchema, doubtsPrompt, languageRule, resourcePrompt, speechScriptPrompt, topicPrompt } from "./prompts";
import { segmentsFromLines } from "./test-helpers";
import { combineMaterials, materialForRequest } from "@shared/material";

const ENGLISH = "Photosynthesis is how green plants use sunlight to make glucose from carbon dioxide and water, and oxygen is released.";
const HINGLISH =
  "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots. Doubt: stomata kya karte hain?";

const promptText = (p: { system: string; content: Array<{ type: string; text?: string }> }) =>
  [p.system, ...p.content.map((c) => c.text ?? "")].join("\n");

describe("languageRule", () => {
  test("English only forbids Hindi words outright", () => {
    const rule = languageRule(languageProfileOfText(ENGLISH));
    expect(rule).toContain("English only");
    expect(rule).toMatch(/Do not add any Hindi or Hinglish words/);
  });

  test("a mix states the measured proportion and asks to match it, Hindi in Roman script", () => {
    const rule = languageRule(languageProfileOfText(HINGLISH));
    expect(rule).toContain("about 60% English, 40% Hindi");
    expect(rule).toMatch(/Write mainly in English, with a good amount of Hindi \(about 40% of the words\)/);
    expect(rule).toMatch(/do not write more or less of either language than they used/);
    expect(rule).toContain('A sentence in their mix sounds like: "You explained the core idea well, bas chlorophyll ka role miss ho gaya');
    expect(rule).toMatch(/Roman script.*never in Devanagari/);
  });

  test("an even mix says so", () => {
    const rule = languageRule({ words: 100, mix: [{ lang: "hi", share: 0.52 }, { lang: "en", share: 0.48 }] });
    expect(rule).toMatch(/Mix Hindi and English about equally/);
  });

  test("mostly one language keeps the other to a word or phrase here and there", () => {
    const rule = languageRule({ words: 100, mix: [{ lang: "en", share: 0.85 }, { lang: "hi", share: 0.15 }] });
    expect(rule).toMatch(/Write mostly in English, with Hindi only where they would use it/);
    expect(rule).toContain("about 15% of the words");
  });

  test.each([
    ["bn", "Bengali", "Bengali script", "শুধু chlorophyll-এর role টা miss হয়ে গেছে"],
    ["mr", "Marathi", "Devanagari", "फक्त chlorophyll चा role miss झाला"],
    ["gu", "Gujarati", "Gujarati script", "બસ chlorophyll નો role miss થઈ ગયો"],
    ["ta", "Tamil", "Tamil script", "ஆனா chlorophyll-ஓட role miss ஆயிடுச்சு"],
    ["te", "Telugu", "Telugu script", "కానీ chlorophyll role miss అయ్యింది"],
    ["kn", "Kannada", "Kannada script", "ಆದ್ರೆ chlorophyll role miss ಆಯ್ತು"],
  ])("%s mixed with English: the proportion, an example at that balance, its own script with English terms in English letters", (lang, name, script, example) => {
    const rule = languageRule({ words: 100, mix: [{ lang: "en", share: 0.6 }, { lang, share: 0.4 }] });
    expect(rule).toContain(`about 60% English, 40% ${name}`);
    expect(rule).toMatch(new RegExp(`Write mainly in English, with a good amount of ${name}`));
    expect(rule).toContain(`A sentence in their mix sounds like: "You explained the core idea well, ${example}, so add it next time."`);
    expect(rule).toContain(`Write ${name} in ${script}, never in Roman letters, and keep English words and technical terms in English letters.`);
    expect(rule).not.toContain("Write any other language in its usual script");
  });

  test("an even Tamil-English mix and a mostly-Tamil one get their own example sentences", () => {
    expect(languageRule({ words: 100, mix: [{ lang: "ta", share: 0.5 }, { lang: "en", share: 0.5 }] })).toContain(
      '"நீ core idea-வ correct-ஆ explain பண்ணே, ஆனா chlorophyll-ஓட role miss ஆயிடுச்சு."',
    );
    expect(languageRule({ words: 100, mix: [{ lang: "ta", share: 0.85 }, { lang: "en", share: 0.15 }] })).toMatch(/"நீ முக்கியமான விஷயத்தை/);
  });

  test("Hindi stays in Roman script next to Marathi in Devanagari", () => {
    const rule = languageRule({ words: 100, mix: [{ lang: "mr", share: 0.5 }, { lang: "hi", share: 0.3 }, { lang: "en", share: 0.2 }] });
    expect(rule).toContain('Write Hindi in Roman script, the way Hinglish is typed ("kyunki", "hota hai"), never in Devanagari.');
    expect(rule).toContain("Write Marathi in Devanagari, never in Roman letters");
  });

  test("Hindi only, another language, and too little speech", () => {
    expect(languageRule({ words: 50, mix: [{ lang: "hi", share: 1 }] })).toMatch(/Write in Hindi, keeping only the English technical terms/);
    expect(languageRule({ words: 50, mix: [{ lang: "es", share: 1 }] })).toMatch(/Write in Spanish/);
    expect(languageRule({ words: 3, mix: [{ lang: "hi", share: 1 }] })).toMatch(/too little speech to tell/);
  });
});

const topic: Topic = {
  id: "t1",
  title: "Photosynthesis",
  band: "getting-there",
  fill: 0.5,
  keyPoints: [
    { id: "t1-k1", statement: "Chlorophyll absorbs light.", importance: "core", source: "general", verdict: "missed", evidence: null, correction: null },
  ],
} as unknown as Topic;

describe("prompts carry the student's language rule", () => {
  test("gap fix: from the transcript when the phone sent no profile, and the phone's profile wins when sent", () => {
    const base = { kind: "gap-fix", topic, keyPointId: "t1-k1", level: "class-10", material: null } as const;
    const english = promptText(resourcePrompt({ ...base, transcript: ENGLISH } as ResourceRequest));
    expect(english).toContain("English only");
    expect(english).not.toMatch(/natural Hinglish with English technical terms if they spoke Hinglish/);

    const sent = promptText(
      resourcePrompt({ ...base, transcript: ENGLISH, language: { words: 40, mix: [{ lang: "hi", share: 0.5 }, { lang: "en", share: 0.5 }] } } as ResourceRequest),
    );
    expect(sent).toMatch(/about 50% Hindi, 50% English/);
  });

  test("recap gets the rule and a transcript excerpt", () => {
    const p = promptText(
      resourcePrompt({
        kind: "recap",
        report: { topics: [topic], doubts: [] },
        level: "class-10",
        transcript: ENGLISH,
        material: null,
      } as unknown as ResourceRequest),
    );
    expect(p).toContain("English only");
    expect(p).toContain(`How the student speaks (transcript excerpt):\n${ENGLISH}`);
  });

  test("topic verdicts and doubt answers", () => {
    const segments = segmentsFromLines([ENGLISH]);
    const language = languageProfileOfText(ENGLISH);
    const t = promptText(
      topicPrompt({ level: "class-10", topic: { id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }, otherTopicTitles: [], segments, material: null, language }),
    );
    expect(t).toContain("English only");
    const d = promptText(
      doubtsPrompt({ level: "class-10", doubts: [{ id: "d1", question: "Why?", quote: "doubt why", topicId: null }], segments, material: null, language }),
    );
    expect(d).toContain("English only");
  });
});

test("speech script prompt sends the sentences as a JSON array under its heading", () => {
  const p = speechScriptPrompt(["Ye core idea hai.", "Well done."], "hi", "Devanagari");
  expect(p.content[0]).toEqual({ type: "text", text: 'Sentences (JSON array):\n["Ye core idea hai.","Well done."]' });
});

test("speech script prompt asks for every word in the voice's script, English terms re-spelled, never translated", () => {
  const hi = speechScriptPrompt(["Ye core idea hai."], "hi", "Devanagari").system;
  expect(hi).toContain("Write every word in Devanagari, so that no Latin letters are left.");
  expect(hi).toContain('"photosynthesis" → "फ़ोटोसिंथेसिस"');
  expect(hi).toContain("never a Hindi translation");
  const ta = speechScriptPrompt(["Photosynthesis ஒளிச்சேர்க்கை."], "ta", "Tamil").system;
  expect(ta).toContain("Tamil text-to-speech voice");
  expect(ta).toContain("Write every word in Tamil");
  expect(ta).not.toContain("फ़ोटोसिंथेसिस"); // the Devanagari examples are for Hindi only
  expect(ta).toContain('"resistance" → "ரெசிஸ்டன்ஸ்"');
  expect(ta).toContain('"ATP" → "ஏ டி பி"');
  for (const [lang, script] of [["bn", "Bengali"], ["mr", "Devanagari"], ["gu", "Gujarati"], ["te", "Telugu"], ["kn", "Kannada"]] as const) {
    expect(speechScriptPrompt(["Ohm's law."], lang, script).system).toMatch(/"photosynthesis" → "[^"a-z]+"/);
  }
  // A voice language without examples still gets the rules.
  expect(speechScriptPrompt(["Ohm's law."], "ur", "Urdu (Perso-Arabic)").system).toContain("Write every word in Urdu (Perso-Arabic)");
});

test("gap fix and recap prompts keep to the student's class, including what to study next", () => {
  const base = { level: "class-10" as const, transcript: "", material: null };
  const topic = { id: "t1", title: "Photosynthesis", keyPoints: [], meter: 0, band: 0 } as never;
  const report = { sessionId: "s", status: "complete", durationMs: 1, topics: [], doubts: [], gaps: [] } as never;
  const gap = resourcePrompt({ kind: "gap-fix", topic, keyPointId: "k1", ...base }).system;
  const recap = resourcePrompt({ kind: "recap", report, ...base }).system;
  for (const system of [gap, recap]) {
    expect(system).toContain("Stay inside the syllabus ceiling in the level line in everything you write");
    expect(system).toContain("no bold or italics");
  }
  expect(recap).toContain("What to study next: about 40 words: only the points they missed or got wrong in this report, by name");
  expect(recap).toContain("Never bring in a topic the report does not have.");
});

describe("the needs as the model sees them", () => {
  // The schema text is part of the prompt: with seeded sampling, the same field in another key order is another
  // prompt, and the golden evals were measured on this one. Lenient parsing (.catch) must not show in it.
  test("required, in the measured key order, with no default", () => {
    const topic = toJsonSchema(TopicOutputSchema) as { properties: { keyPoints: { items: { required: string[]; properties: { needs: object } } } } };
    const item = topic.properties.keyPoints.items;
    expect(item.required).toContain("needs");
    expect(Object.keys(item.properties.needs)).toEqual(["type", "items", "description"]);
    const practice = toJsonSchema(PracticeCheckOutputSchema) as { required: string[]; properties: { needs: object } };
    expect(practice.required).toContain("needs");
    expect(Object.keys(practice.properties.needs)).toEqual(["type", "items", "description"]);
  });
});

describe("notes in the prompts", () => {
  const segments = segmentsFromLines([ENGLISH]);
  const language = languageProfileOfText(ENGLISH);
  const one = {
    id: "m-a",
    kind: "pdf" as const,
    fileName: "chapter.pdf",
    title: "Photosynthesis notes",
    topics: ["Photosynthesis"],
    facts: [{ id: "f1", text: "Chlorophyll absorbs light.", topicHint: "Photosynthesis" }],
    pages: 3,
  };
  const doubts = (material: typeof one | null) =>
    promptText(doubtsPrompt({ level: "class-10", doubts: [{ id: "d1", question: "Why?", quote: "doubt why", topicId: null }], segments, material, language }));

  test("one note is described as before, and the notes are not trusted where they are wrong", () => {
    const text = doubts(one);
    expect(text).toContain(
      'The student attached material: "Photosynthesis notes" (pdf, file chapter.pdf). It covers: Photosynthesis.\nThese facts were extracted from it.',
    );
    expect(text).toContain("except where it is factually wrong: notes can contain mistakes, and a mistake is never taught as true.");
  });

  test("the topic pass judges against the correct fact and names what the notes have wrong", () => {
    const text = promptText(
      topicPrompt({
        level: "class-9",
        topic: { id: "t1", title: "Sound", segmentIds: ["s0"] },
        otherTopicTitles: [],
        segments,
        material: one,
        language,
      }),
    );
    expect(text).toContain("Notes can be wrong");
    expect(text).toMatch(/judge the student against the correct fact \(repeating the notes' mistake is wrong; stating the correct fact is solid\)/);
    expect(TopicOutputSchema.parse({ keyPoints: [{ statement: "S", importance: "core", source: "material", needs: [], rationale: "r", verdict: "missed", evidence: null, correction: null }] }).keyPoints[0]!.notesError).toBeNull();
  });

  test("several notes are each named, then their facts together", () => {
    const link = { ...one, id: "m-b", kind: "link" as const, fileName: "Stomata", url: "https://example.org/stomata", title: "Stomata page", topics: ["Stomata"], pages: null, facts: [] };
    const both = combineMaterials([one, { ...link, facts: [{ id: "f1", text: "Stomata open in light.", topicHint: "Stomata" }] }]);
    const text = doubts(materialForRequest(both) as typeof one);
    expect(text).toContain("The student attached 2 pieces of material:");
    expect(text).toContain('1. "Photosynthesis notes" (pdf, file chapter.pdf). It covers: Photosynthesis.');
    expect(text).toContain('2. "Stomata page" (link, link https://example.org/stomata). It covers: Stomata.');
    expect(text).toContain("These facts were extracted from them.");
    expect(text).toContain("- [f1] (Photosynthesis) Chlorophyll absorbs light.\n- [f2] (Stomata) Stomata open in light.");
  });
});
