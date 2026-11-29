import { describe, expect, it } from "vitest";
import type { Segment } from "@shared/segment";
import { countParkedDoubts, detectParkedDoubts } from "./doubt";

const segs = (...texts: string[]): Segment[] =>
  texts.map((text, i) => ({ id: `s${i}`, seq: i, text, startMs: i * 1000, endMs: i * 1000 + 900 }));

describe("detectParkedDoubts", () => {
  it("parks a doubt with the question after the trigger, quote starting at the trigger", () => {
    const d = detectParkedDoubts(segs("Doubt: stomata kya karte hain?"));
    expect(d).toHaveLength(1);
    expect(d[0]?.segmentId).toBe("s0");
    expect(d[0]?.quote.startsWith("Doubt")).toBe(true);
  });

  it("parks a doubt in the middle of a Hinglish sentence", () => {
    expect(
      detectParkedDoubts(segs("mera ek doubt hai ki real GDP aur nominal GDP mein inflation ko kaise adjust karte hain?")),
    ).toHaveLength(1);
  });

  it("parks a Devanagari trigger", () => {
    expect(detectParkedDoubts(segs("डाउट: El Nino का monsoon पे क्या effect होता है?"))).toHaveLength(1);
  });

  it.each([
    ["Marathi", "डाउट: transpiration चा water cycle मध्ये काय role आहे?"],
    ["Bengali", "ডাউট: resistance কেন length বাড়লে বাড়ে?"],
    ["Gujarati", "ડાઉટ: ભાવ વધે તો demand કેમ ઘટે છે?"],
    ["Tamil", "டவுட்: length அதிகமானா resistance ஏன் அதிகமாகுது?"],
    ["Tamil, doubt-u", "எனக்கு ஒரு டவுட்டு, mitochondria எப்படி ATP பண்ணுது?"],
    ["Telugu", "నాకు ఒక డౌట్, resistance ఎందుకు పెరుగుతుంది?"],
    ["Kannada", "ಒಂದು ಡೌಟ್, ಈ reaction ಯಾಕೆ exothermic?"],
    ["Tamil, in Roman", "enakku oru doubt, resistance yen increase aagudhu?"],
    // Live Deepgram output for a spoken Tamil sentence (2026-11-29): "doubt" came back with a dental t.
    ["Tamil, as Deepgram spelled it", "எனக்கு ஒரு டவுத் அதிகமானா ரெசிஸ்டன்ஸ் ஏன் அதிகமாகுது"],
    ["Bengali, as Deepgram spelled it", "আমার একটা ডাউট লিংক বার্লে রেজিস্টেন্সও কেন বাড়ে"],
  ])("parks a %s trigger", (_, text) => {
    expect(detectParkedDoubts(segs(text))).toHaveLength(1);
  });

  it.each([
    "எனக்கு டவுட் இல்ல, எல்லாம் புரிஞ்சுது",
    "enakku doubt illa, ellam purinjudhu",
    "నాకు డౌట్ లేదు, అంతా అర్థమైంది",
    "ಏನೂ ಡೌಟ್ ಇಲ್ಲ ಈ chapter ಅಲ್ಲಿ",
    "আমার কোনো ডাউট নেই এই chapter এ",
    "મને કોઈ ડાઉટ નથી આ chapter માં",
    "मला काही डाउट नाही या chapter मध्ये",
    "டவுட் க்ளியர் ஆயிடுச்சு, next topic போலாம்",
    "டவுட் இல்லாம இது தான் correct answer",
    "ఇది డౌట్ లేకుండా correct",
  ])("does not park a negated trigger in another Indian language: %s", (text) => {
    expect(detectParkedDoubts(segs(text))).toEqual([]);
  });

  it("parks a doubt whose question starts the next segment", () => {
    const d = detectParkedDoubts(segs("...chalo ek doubt.", "valves kyun zaroori hain?"));
    expect(d).toHaveLength(1);
    expect(d[0]?.segmentId).toBe("s0");
    expect(d[0]?.quote).toBe("doubt. valves kyun zaroori hain?");
  });

  it.each([
    "isme koi doubt nahi hai ki ye pehla uprising tha",
    "Rani Lakshmibai, no doubt about it, Jhansi se ladi",
    "pehle doubt tha ab doubt clear ho gaya",
    "I don't have any doubt",
    "without a doubt it is correct",
    "Mujhe koi doubt nahi hai.",
    "I don’t have any doubt about this",
    "मुझे कोई डाउट नहीं है इस topic में",
  ])("does not park a negated trigger: %s", (text) => {
    expect(detectParkedDoubts(segs(text))).toHaveLength(0);
  });

  it("does not park a lone final trigger with nothing after it", () => {
    expect(detectParkedDoubts(segs("photosynthesis ho gaya", "Doubt."))).toHaveLength(0);
  });

  it("does not park when the trigger has only one word after it and no next segment", () => {
    expect(detectParkedDoubts(segs("ek doubt hai"))).toHaveLength(0);
  });

  it("is case-insensitive and punctuation-tolerant", () => {
    expect(detectParkedDoubts(segs("DOUBT!!! stomata kya karte hain"))).toHaveLength(1);
    expect(detectParkedDoubts(segs("(dout) stomata kya karte hain"))).toHaveLength(1);
  });

  it("is word-bounded: doubtful is not a trigger", () => {
    expect(detectParkedDoubts(segs("ye answer doubtful hai kya sach mein"))).toHaveLength(0);
  });

  it("parks two separate doubts in one session", () => {
    const d = detectParkedDoubts(
      segs("doubt stomata kya karte hain", "phir transpiration dekha", "ek aur doubt xylem kaise kaam karta hai"),
    );
    expect(d.map((x) => x.segmentId)).toEqual(["s0", "s2"]);
  });
});

describe("countParkedDoubts", () => {
  it("never counts the same trigger twice over a growing list", () => {
    const all = segs("doubt stomata kya karte hain", "phir transpiration dekha", "ek aur doubt xylem kaise kaam karta hai");
    expect(countParkedDoubts(all.slice(0, 1))).toBe(1);
    expect(countParkedDoubts(all.slice(0, 2))).toBe(1);
    expect(countParkedDoubts(all)).toBe(2);
    expect(countParkedDoubts(all)).toBe(2);
  });

  it("is 0 for no segments", () => {
    expect(countParkedDoubts([])).toBe(0);
  });
});

describe("orchestrator regression: English 'Doubt: the …'", () => {
  it("parks 'Doubt: the function of stomata kya hai?'", () => {
    const segs = [{ id: "s0", seq: 0, startMs: 0, endMs: 1000, text: "Doubt: the function of stomata kya hai?" }];
    expect(detectParkedDoubts(segs)).toHaveLength(1);
  });
});
