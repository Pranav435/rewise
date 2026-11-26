import { describe, expect, it } from "vitest";
import { isIos, isStandalone, needsIosInstallHint } from "./platform";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36";

const win = (navigator: object, standaloneMedia = false) => ({
  navigator: { userAgent: "", ...navigator },
  matchMedia: (q: string) => ({ matches: standaloneMedia && q.includes("standalone") }),
});

describe("isStandalone", () => {
  it("is true for iOS navigator.standalone", () => expect(isStandalone(win({ standalone: true }))).toBe(true));
  it("is true for display-mode: standalone", () => expect(isStandalone(win({}, true))).toBe(true));
  it("is false in a browser tab", () => expect(isStandalone(win({ standalone: false }))).toBe(false));
  it("is false without matchMedia", () => expect(isStandalone({ navigator: { userAgent: "" } })).toBe(false));
});

describe("isIos", () => {
  it("detects iPhone", () => expect(isIos(win({ userAgent: IPHONE }))).toBe(true));
  it("detects iPadOS with a desktop UA and touch", () =>
    expect(isIos(win({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5 }))).toBe(true));
  it("does not treat a touchless Mac as iOS", () =>
    expect(isIos(win({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0 }))).toBe(false));
  it("does not treat Android as iOS", () => expect(isIos(win({ userAgent: PIXEL }))).toBe(false));
});

describe("needsIosInstallHint", () => {
  it("is true on iOS in a tab", () => expect(needsIosInstallHint(win({ userAgent: IPHONE }))).toBe(true));
  it("is false once installed", () =>
    expect(needsIosInstallHint(win({ userAgent: IPHONE, standalone: true }))).toBe(false));
});

describe("needsIosInstallHint in other iOS browsers", () => {
  const uas = {
    chrome: IPHONE.replace("Version/18.0", "CriOS/126.0") ,
    firefox: IPHONE + " FxiOS/128.0",
    edge: IPHONE + " EdgiOS/126.0",
    facebook: IPHONE + " [FBAN/FBIOS;FBAV/450.0]",
    instagram: IPHONE + " Instagram 330.0",
    google: IPHONE + " GSA/300.0",
  };
  for (const [name, userAgent] of Object.entries(uas)) {
    it(`gives nothing in ${name}`, () => expect(needsIosInstallHint(win({ userAgent }))).toBe(false));
  }
});
