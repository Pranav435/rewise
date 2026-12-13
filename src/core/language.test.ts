import { describe, expect, test } from "vitest";
import { blendProfiles, classifyWord, languageProfile, languageProfileOfText, mergeProfiles, onlyLanguages, shareOf, sumProfiles } from "./language";
import { deepgramListen, sessionListenLanguages } from "@shared/account";
import { likelyRecapLang } from "@shared/language";

describe("classifyWord", () => {
  test("reads the script first, then Romanised Hindi, then English", () => {
    expect(classifyWord("मानसून")).toBe("hi");
    expect(classifyWord("হ্যাঁ")).toBe("bn");
    expect(classifyWord("привет")).toBe("ru");
    expect(classifyWord("hai,")).toBe("hi");
    expect(classifyWord("Karte")).toBe("hi");
    expect(classifyWord("glucose.")).toBe("en");
  });

  test("leaves out numbers and words both languages share", () => {
    expect(classifyWord("1857")).toBeNull();
    expect(classifyWord("—")).toBeNull();
    for (const w of ["to", "me", "the", "main", "log", "char"]) expect(classifyWord(w)).toBeNull();
  });
});

describe("languageProfile", () => {
  test("an English-only explanation is all English", () => {
    const p = languageProfileOfText(
      "Photosynthesis is the process by which green plants use sunlight to make glucose from carbon dioxide and water.",
    );
    expect(p.mix).toEqual([{ lang: "en", share: 1 }]);
  });

  test("Hinglish has both, in proportion", () => {
    const p = languageProfileOfText(
      "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots. Doubt: stomata kya karte hain?",
    );
    expect(p.mix.map((m) => m.lang)).toEqual(["en", "hi"]);
    expect(shareOf(p, "en")).toBeCloseTo(0.58, 2);
    expect(shareOf(p, "hi")).toBeCloseTo(0.42, 2);
  });

  test("Hindi in Devanagari counts as Hindi", () => {
    const p = languageProfileOfText("मानसून basically seasonal winds हैं जो गर्मियों में sea से land की तरफ blow करती हैं।");
    expect(shareOf(p, "hi")).toBeGreaterThan(0.5);
  });

  test("each Indian script names its language", () => {
    const p = languageProfileOfText(
      "Ohm's law என்னன்னா current potential difference-க்கு proportional. Resistance ఎక్కువ అయితే current తగ్గుతుంది. ಇದು ಸರಿ. આ સાચું છે. এটা ঠিক।",
    );
    for (const lang of ["ta", "te", "kn", "gu", "bn", "en"]) expect(shareOf(p, lang)).toBeGreaterThan(0);
    expect(shareOf(p, "hi")).toBe(0);
  });

  test("Devanagari reads as Marathi when the segment uses Marathi words, else as Hindi", () => {
    const marathi = languageProfileOfText("Water cycle म्हणजे पाणी evaporation ने वाफ होऊन वर जाते आणि ढग बनतात.");
    expect(shareOf(marathi, "mr")).toBeGreaterThan(0.5);
    expect(shareOf(marathi, "hi")).toBe(0);
    const hindi = languageProfileOfText("Water cycle में पानी evaporation से भाप बनकर ऊपर जाता है और बादल बनते हैं।");
    expect(shareOf(hindi, "hi")).toBeGreaterThan(0.5);
    expect(shareOf(hindi, "mr")).toBe(0);
    // Romanised Hindi stays Hindi even next to Marathi Devanagari: only Devanagari words switch.
    expect(classifyWord("hai")).toBe("hi");
    // Hindi with none of the commonest Hindi words, and words Marathi also uses with another meaning: still Hindi.
    expect(languageProfileOfText("ओज़ोन की परत सूरज की किरणों को रोकती").mix).toEqual([{ lang: "hi", share: 1 }]);
    expect(languageProfileOfText("बारिश आता").mix).toEqual([{ lang: "hi", share: 1 }]);
  });

  test("a language under 6% is dropped as noise and the rest renormalised", () => {
    const english = Array.from({ length: 40 }, () => "plants make glucose").join(" ");
    const p = languageProfileOfText(`${english} accha`);
    expect(p.mix).toEqual([{ lang: "en", share: 1 }]);
    expect(p.words).toBe(121);
  });

  test("provider tags name Latin-script languages, but the script and Romanised Hindi beat a wrong tag", () => {
    const p = languageProfile([
      {
        text: "",
        words: [
          { text: "la", startMs: 0, endMs: 1, lang: "es" },
          { text: "fotosíntesis", startMs: 1, endMs: 2, lang: "es" },
          { text: "es", startMs: 2, endMs: 3, lang: "es" },
          { text: "glucose", startMs: 3, endMs: 4, lang: "en" },
          { text: "हैं", startMs: 4, endMs: 5, lang: "en" },
          { text: "hai", startMs: 5, endMs: 6, lang: "en" },
          { text: "to", startMs: 6, endMs: 7, lang: "en" },
        ],
      },
    ]);
    expect(Object.fromEntries(p.mix.map((m) => [m.lang, m.share]))).toEqual({ es: 0.43, hi: 0.29, en: 0.29 });
  });

  test("a tag naming another language of the word's script beats the script: Deepgram's Marathi on Devanagari", () => {
    const at = (text: string, lang: string, i: number) => ({ text, startMs: i, endMs: i + 1, lang });
    const p = languageProfile([
      {
        text: "",
        words: [at("पाणी", "mr", 0), at("वाफ", "mr", 1), at("होते", "mr", 2), at("evaporation", "en", 3), at("हैं", "en", 4), at("மழை", "en", 5)],
      },
    ]);
    expect(Object.fromEntries(p.mix.map((m) => [m.lang, m.share]))).toEqual({ mr: 0.5, en: 0.17, hi: 0.17, ta: 0.17 });
  });

  test("a Latin-script word tagged with an Indian language counts as that language", () => {
    const p = languageProfile([{ text: "", words: [{ text: "romba", startMs: 0, endMs: 1, lang: "ta" }, { text: "current", startMs: 1, endMs: 2, lang: "en" }] }]);
    expect(Object.fromEntries(p.mix.map((m) => [m.lang, m.share]))).toEqual({ ta: 0.5, en: 0.5 });
  });

  test("an English word tagged with a language the session writes in its own script is English (C1)", () => {
    const at = (text: string, lang: string, i: number) => ({ text, startMs: i, endMs: i + 1, lang });
    // Deepgram tags code-mixed speech by the utterance: every word here came back "hi".
    const p = languageProfile([
      { text: "", words: [at("state", "hi", 0), at("government", "hi", 1), at("का", "hi", 2), at("revision", "hi", 3), at("होगा.", "hi", 4)] },
      { text: "", words: [at("Chief", "hi", 5), at("Minister", "hi", 6)] },
      { text: "", words: [at("hai", "hi", 7)] },
    ]);
    expect(Object.fromEntries(p.mix.map((m) => [m.lang, m.share]))).toEqual({ en: 0.63, hi: 0.38 });
    // Without any Devanagari, a Latin word's Indian-language tag is still all there is to go on.
    const roman = languageProfile([{ text: "", words: [at("state", "hi", 0), at("sarkar", "hi", 1)] }]);
    expect(roman.mix).toEqual([{ lang: "hi", share: 1 }]);
  });

  test("the real Hinglish civics recording measures as Hindi and English, not 100% Hindi (C1)", async () => {
    const fixture = (await import(/* @vite-ignore */ "../../fixtures/segments/c1-civics-real.json")) as {
      default: { analyseRequest: { segments: Parameters<typeof languageProfile>[0] } };
    };
    const segments = fixture.default.analyseRequest.segments;
    // As Deepgram sent it: every word, English ones included, tagged "hi".
    expect(segments.flatMap((s) => s.words ?? []).every((w) => w.lang === "hi")).toBe(true);
    const p = languageProfile(segments);
    expect(p.mix.map((m) => m.lang).sort()).toEqual(["en", "hi"]);
    expect(shareOf(p, "en")).toBeGreaterThanOrEqual(0.25);
    expect(shareOf(p, "hi")).toBeGreaterThanOrEqual(0.5);
  });

  test("a Bengali tag beats the Romanised Hindi list on words both share (ki, ke)", () => {
    const words = ["tumi", "ki", "kore", "ami", "ki", "ke"].map((text, i) => ({ text, startMs: i, endMs: i + 1, lang: "bn" }));
    expect(languageProfile([{ text: "", words }]).mix).toEqual([{ lang: "bn", share: 1 }]);
  });

  test("no words, no mix", () => {
    expect(languageProfileOfText("123 …")).toEqual({ words: 0, mix: [] });
  });
});

describe("likelyRecapLang (the voice the phone downloads early)", () => {
  test("Hindi in the mix means the Hindi voice; mostly another voice language means that one; else English", () => {
    expect(likelyRecapLang({ words: 40, mix: [{ lang: "en", share: 0.9 }, { lang: "hi", share: 0.1 }] })).toBe("hi");
    expect(likelyRecapLang({ words: 40, mix: [{ lang: "ta", share: 0.8 }, { lang: "en", share: 0.2 }] })).toBe("ta");
    expect(likelyRecapLang({ words: 40, mix: [{ lang: "en", share: 1 }] })).toBe("en");
  });
  test("any Indian language in the mix means its voice, even when English leads", () => {
    for (const lang of ["bn", "mr", "gu", "ta", "te", "kn"]) {
      expect(likelyRecapLang({ words: 40, mix: [{ lang: "en", share: 0.7 }, { lang, share: 0.3 }] })).toBe(lang);
    }
  });
  test("a sliver of a script Rewise does not listen for (Urdu, Malayalam) does not switch the voice", () => {
    expect(likelyRecapLang({ words: 40, mix: [{ lang: "en", share: 0.9 }, { lang: "ur", share: 0.1 }] })).toBe("en");
    expect(likelyRecapLang({ words: 40, mix: [{ lang: "ml", share: 0.8 }, { lang: "en", share: 0.2 }] })).toBe("ml");
  });
  test("too little speech to tell: no guess (a wrong one costs a whole voice download)", () => {
    expect(likelyRecapLang(undefined)).toBeNull();
    expect(likelyRecapLang({ words: 3, mix: [{ lang: "en", share: 1 }] })).toBeNull();
  });
});

describe("usual language", () => {
  test("mergeProfiles weighs sessions by words and skips thin ones", async () => {
    const { mergeProfiles } = await import("./language");
    const merged = mergeProfiles([
      { words: 300, mix: [{ lang: "hi", share: 0.5 }, { lang: "en", share: 0.5 }] },
      { words: 100, mix: [{ lang: "en", share: 1 }] },
      { words: 3, mix: [{ lang: "ta", share: 1 }] },
    ]);
    expect(merged.words).toBe(400);
    expect(merged.mix).toEqual([{ lang: "en", share: 0.63 }, { lang: "hi", share: 0.38 }]);
  });

  test("pickLanguage keeps a measurable session's own mix and falls back only when it is too thin", async () => {
    const { pickLanguage } = await import("./language");
    const usual = { words: 200, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] };
    const english = { words: 40, mix: [{ lang: "en", share: 1 }] };
    expect(pickLanguage(english, usual)).toBe(english);
    expect(pickLanguage({ words: 2, mix: [{ lang: "en", share: 1 }] }, usual)).toBe(usual);
    expect(pickLanguage({ words: 2, mix: [] }, undefined)).toEqual({ words: 2, mix: [] });
    expect(pickLanguage({ words: 2, mix: [] }, { words: 5, mix: [{ lang: "hi", share: 1 }] })).toEqual({ words: 2, mix: [] });
  });
});

describe("sumProfiles and blendProfiles (Talk it through)", () => {
  const hinglish = { words: 6, mix: [{ lang: "hi", share: 0.5 }, { lang: "en", share: 0.5 }] };
  const english = { words: 200, mix: [{ lang: "en", share: 1 }] };

  test("sumProfiles counts every short turn, however few words it has", () => {
    const short = [
      { words: 3, mix: [{ lang: "hi", share: 1 }] },
      { words: 3, mix: [{ lang: "en", share: 1 }] },
    ];
    expect(mergeProfiles(short).words).toBe(0); // the session merge leaves thin ones out
    expect(sumProfiles(short)).toEqual({ words: 6, mix: [{ lang: "en", share: 0.5 }, { lang: "hi", share: 0.5 }] });
    expect(sumProfiles([])).toEqual({ words: 0, mix: [] });
  });

  test("blendProfiles mixes the shares by weight and drops slivers", () => {
    const half = blendProfiles(hinglish, english, 0.5);
    expect(half.mix).toEqual([{ lang: "en", share: 0.75 }, { lang: "hi", share: 0.25 }]);
    expect(blendProfiles(hinglish, english, 1).mix).toEqual([{ lang: "en", share: 0.5 }, { lang: "hi", share: 0.5 }]);
    expect(blendProfiles(hinglish, english, 0).mix).toEqual([{ lang: "en", share: 1 }]);
    // 0.1 × 0.5 = 5% Hindi: under the floor, so English alone.
    expect(blendProfiles(hinglish, english, 0.1).mix).toEqual([{ lang: "en", share: 1 }]);
  });

  test("an empty side gives the other one whole; weights outside 0..1 are clamped", () => {
    expect(blendProfiles({ words: 0, mix: [] }, english, 0.9).mix).toEqual(english.mix);
    expect(blendProfiles(hinglish, { words: 0, mix: [] }, 0.1).mix).toEqual([{ lang: "en", share: 0.5 }, { lang: "hi", share: 0.5 }]);
    expect(blendProfiles(hinglish, english, 7).mix).toEqual(blendProfiles(hinglish, english, 1).mix);
  });
});

describe("a session's own languages (Talk it through, owner 2026-12-12)", () => {
  test("onlyLanguages keeps the named languages, renormalised, with the words they had", () => {
    const heard = { words: 40, mix: [{ lang: "gu", share: 0.5 }, { lang: "en", share: 0.3 }, { lang: "hi", share: 0.2 }] };
    expect(onlyLanguages(heard, ["hi", "en"])).toEqual({ words: 20, mix: [{ lang: "en", share: 0.6 }, { lang: "hi", share: 0.4 }] });
    expect(onlyLanguages(heard, ["ta"])).toEqual({ words: 0, mix: [] });
  });

  test("a session with an Indian language: the conversation listens for it and English, not the student's others", () => {
    const chosen = ["hi", "gu", "ta"] as const;
    expect(sessionListenLanguages({ words: 300, mix: [{ lang: "hi", share: 0.6 }, { lang: "en", share: 0.4 }] }, chosen)).toEqual(["en", "hi"]);
    // Gujarati alone still expects English terms.
    expect(sessionListenLanguages({ words: 300, mix: [{ lang: "gu", share: 1 }] }, chosen)).toEqual(["en", "gu"]);
  });

  test("an English session listens for English and the student's own languages, so they can switch partway (owner, 2026-12-12)", () => {
    const chosen = ["hi", "ta"] as const;
    expect(sessionListenLanguages({ words: 300, mix: [{ lang: "en", share: 1 }] }, chosen)).toEqual(["en", "hi", "ta"]);
    // A sliver under 6% is a recognition slip, not a language of the session.
    expect(sessionListenLanguages({ words: 300, mix: [{ lang: "en", share: 0.95 }, { lang: "mr", share: 0.05 }] }, chosen)).toEqual(["en", "hi", "ta"]);
    // No languages chosen: English, which deepgramListen widens to Hindi as well.
    expect(sessionListenLanguages({ words: 300, mix: [{ lang: "en", share: 1 }] }, [])).toEqual(["en"]);
    expect(deepgramListen(sessionListenLanguages({ words: 300, mix: [{ lang: "en", share: 1 }] }, []))).toEqual({ language: "multi", hints: ["en", "hi"] });
  });

  test("an English session never listens for two languages the recogniser mistakes for each other (decision 33)", () => {
    const english = { words: 300, mix: [{ lang: "en", share: 1 }] };
    // Hindi and Gujarati together heard Hindi as Gujarati: Hindi alone is hinted, and Gujarati still comes through.
    expect(sessionListenLanguages(english, ["hi", "gu", "ta", "kn"])).toEqual(["en", "hi", "ta"]);
    expect(deepgramListen(sessionListenLanguages(english, ["hi", "gu"]))).toEqual({ language: "multi", hints: ["en", "hi"] });
    // Gujarati on its own is hinted as before.
    expect(sessionListenLanguages(english, ["gu"])).toEqual(["en", "gu"]);
    expect(sessionListenLanguages({ words: 3, mix: [{ lang: "en", share: 1 }] }, ["mr", "gu"])).toEqual(["en", "mr"]);
  });

  test("a session too short to tell, or in no language Rewise listens in, uses the student's settings and English", () => {
    expect(sessionListenLanguages({ words: 3, mix: [{ lang: "en", share: 1 }] }, ["hi"])).toEqual(["en", "hi"]);
    expect(sessionListenLanguages(undefined, [])).toEqual([]);
    expect(sessionListenLanguages({ words: 100, mix: [{ lang: "ml", share: 1 }] }, ["ta"])).toEqual(["en", "ta"]);
  });
});
