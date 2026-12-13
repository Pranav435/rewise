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

  it("knows Deepgram's Marathi and Tamil spellings of the word (C9)", () => {
    expect(detectParkedDoubts(segs("माझा डाऊट आहे की बाष्पीभवन कसं होतं"))).toHaveLength(1);
    expect(detectParkedDoubts(segs("एक डाऊट्स आहे पाणी कसं वाफ होतं"))).toHaveLength(1);
    expect(detectParkedDoubts(segs("தவுட் இது எப்படி நடக்குது"))).toHaveLength(1);
    expect(detectParkedDoubts(segs("आता काही डाऊट नाही सगळं कळलं"))).toHaveLength(0);
  });

  it('a lone "Doubt." heard as "Down." parks a doubt, but only before a question (C3)', () => {
    // As Deepgram heard it: the bare keyword is a whole utterance.
    expect(detectParkedDoubts(segs("Down.", "Stomata kya karte hain?"))).toEqual([
      { segmentId: "s0", quote: "Down. Stomata kya karte hain?" },
    ]);
    expect(detectParkedDoubts(segs("Down, why does the moon not fall?"))).toHaveLength(1);
    // "down" in its everyday sense: not first, or no question, or not cut off.
    expect(detectParkedDoubts(segs("The ball falls down. Why does it fall?"))).toHaveLength(0);
    expect(detectParkedDoubts(segs("Down.", "The ball comes back to the ground."))).toHaveLength(0);
    expect(detectParkedDoubts(segs("Down the hill the water flows, why is that?"))).toHaveLength(0);
    expect(detectParkedDoubts(segs("Down, the water flows to the sea."))).toHaveLength(0);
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

describe("detectParkedDoubts: natural language, no trigger word", () => {
  it.each([
    // English: the question after the cue
    ["I don't understand why the moon has phases.", "I don't understand why the moon has phases."],
    ["I still don't get how enzymes speed up a reaction", "I still don't get how enzymes speed up a reaction"],
    ["I don't really get why ball bearings reduce friction.", "I don't really get why ball bearings reduce friction."],
    ["Is friction always bad? I'm not sure.", "Is friction always bad? I'm not sure."],
    ["I'm not sure whether xylem or phloem carries water.", "I'm not sure whether xylem or phloem carries water."],
    ["I have no idea how a transformer steps up voltage.", "no idea how a transformer steps up voltage."],
    ["I wonder why ice floats on water.", "I wonder why ice floats on water."],
    ["I'm confused about how the electrons jump between shells.", "I'm confused about how the electrons jump between shells."],
    ["I have a question, how does the heart pump without stopping?", "I have a question, how does the heart pump without stopping?"],
    ["My question is why the sky looks blue.", "My question is why the sky looks blue."],
    ["Okay so I have a question. Why do plants need nitrogen?", "I have a question. Why do plants need nitrogen?"],
    ["I need to check what the difference between mitosis and meiosis is.", "I need to check what the difference between mitosis and meiosis is."],
    // English: the question before the cue
    ["Why is the sky blue? I don't know.", "Why is the sky blue? I don't know."],
    ["What does the Golgi body actually do? Honestly, no idea.", "What does the Golgi body actually do? Honestly, no idea."],
    // Hinglish
    ["Ye samajh nahi aaya ki parallel mein reciprocal kyun lete hain?", "samajh nahi aaya ki parallel mein reciprocal kyun lete hain?"],
    ["mujhe pata nahi ki real GDP kaise nikalte hain", "pata nahi ki real GDP kaise nikalte hain"],
    ["Pata nahi, stomata raat ko kaise band hote hain.", "Pata nahi, stomata raat ko kaise band hote hain."],
    ["Heart mein valves kyun hote hain, pata nahi.", "Heart mein valves kyun hote hain, pata nahi."],
    ["mitosis aur meiosis mein farak samajh nahi aaya", "mitosis aur meiosis mein farak samajh nahi aaya"],
    ["Mera ek question hai, ozone layer kaise banti hai?", "Mera ek question hai, ozone layer kaise banti hai?"],
    ["ye clear nahi hai ki current series mein same kyun rehta hai", "clear nahi hai ki current series mein same kyun rehta hai"],
    ["baad mein check karunga ki Khilafat movement kab shuru hua", "baad mein check karunga ki Khilafat movement kab shuru hua"],
    ["El Nino monsoon ko kaise affect karta hai, sir se poochunga", "El Nino monsoon ko kaise affect karta hai, sir se poochunga"],
    // Devanagari Hindi and Marathi
    ["मुझे समझ नहीं आया कि El Nino का monsoon पे क्या effect होता है", "समझ नहीं आया कि El Nino का monsoon पे क्या effect होता है"],
    ["transpiration चा water cycle मध्ये काय role आहे ते समजलं नाही", "transpiration चा water cycle मध्ये काय role आहे ते समजलं नाही"],
    // Tamil, Telugu, Kannada, Bengali, Gujarati: the verb of not knowing comes last
    ["night-ல plants ஏன் oxygen விடுறதில்லை, அது எனக்கு புரியல.", "night-ல plants ஏன் oxygen விடுறதில்லை, அது எனக்கு புரியல."],
    ["length ఎక్కువైతే resistance ఎందుకు పెరుగుతుందో అర్థం కాలేదు", "length ఎక్కువైతే resistance ఎందుకు పెరుగుతుందో అర్థం కాలేదు"],
    ["ಈ reaction ಯಾಕೆ exothermic ಅಂತ ಗೊತ್ತಿಲ್ಲ", "ಈ reaction ಯಾಕೆ exothermic ಅಂತ ಗೊತ್ತಿಲ್ಲ"],
    ["resistance কেন length বাড়লে বাড়ে বুঝতে পারছি না", "resistance কেন length বাড়লে বাড়ে বুঝতে পারছি না"],
    ["ભાવ વધે તો demand કેમ ઘટે છે એ સમજાયું નહીં", "ભાવ વધે તો demand કેમ ઘટે છે એ સમજાયું નહીં"],
  ])("parks %s", (text, quote) => {
    const d = detectParkedDoubts(segs(text));
    expect(d).toEqual([{ segmentId: "s0", quote }]);
  });

  it.each([
    // Rhetorical questions the student answers, with no cue
    "Ab resistance kya hota hai? Resistance matlab jo current ke flow ko oppose karta hai.",
    "Why is an atom neutral overall? Because the protons equal the electrons.",
    // A hedge or a guess, not a question
    "I'm not sure, but I think the oxygen comes from water.",
    "I'm not sure but I think that's why it rains.",
    "pata nahi, shayad 9.8 hota hai",
    "I don't know, maybe it's the mitochondria.",
    "kitne ATP bante hain pata nahi, shayad 36 ya 38 hote hain",
    // Checking their own answer
    "I'm not sure if this is right.",
    "pata nahi ye sahi hai ya nahi",
    "Kya ye sahi hai? Pata nahi.",
    // Too short to be a question
    "I don't know why.",
    "pata nahi kyun",
    "I don't understand.",
    // Past confusion, now over
    "Pehle mujhe samajh nahi aaya tha ki V equal to IR kaise aata hai, ab clear hai.",
    "mujhe pata nahi tha ki Mars ke do moons hote hain",
    "I didn't understand why the current splits, but now I get it.",
    "pehle samajh nahi aaya ki ye kaise hota hai, phir teacher ne samjhaya",
    "I had no idea how small atoms are.",
    // Someone else's confusion
    "students ko samajh nahi aata ki mass aur weight mein kya farak hai",
    "logon ko pata nahi ki vaccine kaise kaam karti hai",
    // Searching for a word or for how to say it
    "pata nahi isko kya kehte hain, haan, inertia.",
    "I don't know how to explain this part properly.",
    "samajh nahi aa raha kaise explain karun ki current kya hai",
    // Idioms and fillers
    "isme protein, fat aur pata nahi kya kya hota hai",
    "pata nahi kyun mujhe ye chapter bahut boring lagta hai",
    "Pata nahi kyun log kehte hain ki saare acids khatarnak hote hain, lemon mein bhi citric acid hai.",
    "Bahut students confuse ho jaate hain ki acceleration negative kaise ho sakta hai.",
    "Exam mein aksar poochte hain ki speed aur velocity mein kya farak hai.",
    "phir pata nahi kya hua, Gandhi ji ne movement wapas le liya.",
    "patients ko pata nahi chalta ki unko diabetes kab ho gaya",
    // Third person in English is never a cue
    "They don't understand why the current is the same in series.",
    // Not a question at all
    "I don't get marks for diagrams in this chapter.",
    "ek question solve karte hain, two plus two kitna hota hai",
  ])("does not park %s", (text) => {
    expect(detectParkedDoubts(segs(text))).toEqual([]);
  });

  it("parks a cue whose question starts the next segment", () => {
    const d = detectParkedDoubts(segs("mujhe samajh nahi aaya ki", "stomata raat ko kaise band hote hain"));
    expect(d).toEqual([{ segmentId: "s0", quote: "samajh nahi aaya ki stomata raat ko kaise band hote hain" }]);
  });

  it("parks a question in one segment answered with 'I don't know' in the next", () => {
    const d = detectParkedDoubts(segs("Why does the moon have phases?", "I don't know."));
    expect(d).toEqual([{ segmentId: "s0", quote: "Why does the moon have phases? I don't know." }]);
  });

  it("an announced question may be the next segment's sentence", () => {
    const d = detectParkedDoubts(segs("I have a question.", "Why do plants need sunlight?"));
    expect(d).toHaveLength(1);
    expect(d[0]?.quote).toBe("I have a question. Why do plants need sunlight?");
  });

  it("does not let a cue at the end of a segment swallow the next segment's own doubt", () => {
    const d = detectParkedDoubts(
      segs("Valves kyun hote hain pata nahi", "aur mujhe samajh nahi aaya ki xylem kaise kaam karta hai"),
    );
    expect(d.map((x) => x.segmentId)).toEqual(["s0", "s1"]);
  });

  it("parks once when the trigger word and a cue name the same question", () => {
    expect(detectParkedDoubts(segs("Mera ek doubt hai, samajh nahi aaya ki valves kyun zaroori hain"))).toHaveLength(1);
    expect(detectParkedDoubts(segs("Chalo ek doubt.", "Heart ke valves kyun zaroori hain? Pata nahi."))).toHaveLength(1);
  });

  it("parks once when two cues name the same question", () => {
    expect(detectParkedDoubts(segs("I'm confused, I don't understand why the current is the same in series"))).toHaveLength(1);
  });

  it("parks a trigger doubt and a separate natural-language doubt, in the order spoken", () => {
    const d = detectParkedDoubts(
      segs("I don't understand why ice floats.", "phir density dekhi", "Doubt: stomata kya karte hain?"),
    );
    expect(d.map((x) => x.segmentId)).toEqual(["s0", "s2"]);
  });

  it("keeps 9.8 as one number, not a sentence break", () => {
    expect(detectParkedDoubts(segs("I don't know why g is 9.8 on the earth"))).toHaveLength(1);
  });

  it("never counts down over a growing list of segments", () => {
    const all = segs(
      "Photosynthesis mein glucose banta hai.",
      "Heart mein valves kyun hote hain pata nahi",
      "aur mujhe samajh nahi aaya ki",
      "xylem kaise kaam karta hai",
      "Why is the sky blue?",
      "I don't know.",
      "Doubt: stomata kya karte hain?",
    );
    const counts = all.map((_, i) => countParkedDoubts(all.slice(0, i + 1)));
    expect(counts).toEqual([0, 1, 1, 2, 2, 3, 4]);
  });
});

describe("orchestrator regression: English 'Doubt: the …'", () => {
  it("parks 'Doubt: the function of stomata kya hai?'", () => {
    const segs = [{ id: "s0", seq: 0, startMs: 0, endMs: 1000, text: "Doubt: the function of stomata kya hai?" }];
    expect(detectParkedDoubts(segs)).toHaveLength(1);
  });
});
