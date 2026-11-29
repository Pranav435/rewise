import { describe, expect, test } from "vitest";
import { classifyWord, languageProfile, languageProfileOfText, shareOf } from "./language";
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
