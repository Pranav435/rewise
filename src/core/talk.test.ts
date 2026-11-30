import { describe, expect, it } from "vitest";
import { MAX_TALK_MARKERS, talkMarkers } from "./talk";

const seg = (text: string) => ({ text });

describe("talkMarkers", () => {
  it("counts fillers and commands to the listener, most said first, and says which form of you a command shows", () => {
    const out = talkMarkers([
      seg("Toh basically sound ek wave hai yaar, matlab vibration se banti hai."),
      seg("Dekh, jab ball bat pe lagti hai na, matlab awaaz aati hai, simple."),
      seg("Isko dekh kar samajh aata hai."),
      seg("Matlab vacuum mein sound nahi jaati."),
    ]);
    expect(out).toEqual([
      { word: "matlab", count: 3 },
      { word: "basically", count: 1 },
      { word: "yaar", count: 1 },
      { word: "hai na", count: 1 },
      { word: "dekh", count: 1, note: 'a command to the listener in the "tu" form' },
    ]);
  });

  it("finds two-word markers and markers in Indian scripts, and tells the forms of you apart", () => {
    const out = talkMarkers([
      seg("Ye inertia hai na, you know, मतलब देखिए जब bus रुकती है"),
      seg("அதாவது current அதிகமாகும், பாருங்க"),
      seg("ಅಂದ್ರೆ resistance ಜಾಸ್ತಿ, ನೋಡು"),
    ]);
    expect(out.map((m) => m.word)).toEqual(["you know", "hai na", "मतलब", "देखिए", "அதாவது", "பாருங்க", "ಅಂದ್ರೆ", "ನೋಡು"]);
    expect(out.find((m) => m.word === "देखिए")?.note).toContain('respectful "aap" form');
    expect(out.find((m) => m.word === "பாருங்க")?.note).toContain('respectful "neenga" form');
    expect(out.find((m) => m.word === "ನೋಡು")?.note).toContain('"neenu" form');
  });

  it("leaves out ordinary grammar words and words that are something else too", () => {
    expect(talkMarkers([seg("So the sun is like a ball of gas, toh na, jo heat deta hai")])).toEqual([]);
    expect(talkMarkers([seg("A simple machine is a kind of tool; bas ek bus, सरल बस, இது சரி, ಗುರು ಗ್ರಹ")])).toEqual([]);
    expect(talkMarkers([seg("इसे देख कर और सुन के समझ आता है, dekh sakte ho")])).toEqual([]);
    expect(talkMarkers([seg("Basicallyness and dekhna are not markers; neither is unsimple.")])).toEqual([]);
  });

  it("keeps the list short", () => {
    const all = "basically actually literally obviously anyway matlab yaani yaar bhai bro accha arre chalo";
    expect(talkMarkers([seg(all)])).toHaveLength(MAX_TALK_MARKERS);
  });
});
