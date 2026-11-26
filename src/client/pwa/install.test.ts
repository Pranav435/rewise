// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createInstallStore, decideInstallOffer, type BeforeInstallPromptEvent, type OfferInput } from "./install";

function promptEvent(outcome: "accepted" | "dismissed" = "accepted") {
  const e = new Event("beforeinstallprompt", { cancelable: true }) as BeforeInstallPromptEvent;
  e.prompt = vi.fn(async () => {});
  Object.defineProperty(e, "userChoice", { value: Promise.resolve({ outcome }) });
  return e;
}

describe("install store", () => {
  it("stashes the event, prevents the mini-infobar, and prompts once", async () => {
    const store = createInstallStore(window);
    const e = promptEvent();
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(store.getSnapshot().canPrompt).toBe(true);
    expect(await store.promptInstall()).toBe("accepted");
    expect(e.prompt).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().canPrompt).toBe(false);
    expect(await store.promptInstall()).toBe("unavailable");
    store.dispose();
  });

  it("reports a dismissed choice", async () => {
    const store = createInstallStore(window);
    window.dispatchEvent(promptEvent("dismissed"));
    expect(await store.promptInstall()).toBe("dismissed");
    store.dispose();
  });

  it("marks installed on appinstalled and notifies subscribers", () => {
    const store = createInstallStore(window);
    const l = vi.fn();
    store.subscribe(l);
    window.dispatchEvent(promptEvent());
    window.dispatchEvent(new Event("appinstalled"));
    expect(store.getSnapshot()).toEqual({ canPrompt: false, installed: true });
    expect(l).toHaveBeenCalled();
    store.dispose();
  });
});

describe("decideInstallOffer", () => {
  const base: OfferInput = {
    status: "report",
    report: { status: "complete", sessionId: "s-123" },
    installOfferShown: false,
    snapshot: { canPrompt: true, installed: false },
    iosHint: false,
  };
  it("offers Android install after a first real report", () => expect(decideInstallOffer(base)).toBe("android"));
  it("offers the iOS hint when there is no install event but the device is iOS", () =>
    expect(decideInstallOffer({ ...base, snapshot: { canPrompt: false, installed: false }, iosHint: true })).toBe("ios"));
  it("offers nothing on a desktop browser without an event", () =>
    expect(decideInstallOffer({ ...base, snapshot: { canPrompt: false, installed: false } })).toBeNull());
  it("offers only once", () => expect(decideInstallOffer({ ...base, installOfferShown: true })).toBeNull());
  it("never offers when installed", () =>
    expect(decideInstallOffer({ ...base, snapshot: { canPrompt: true, installed: true } })).toBeNull());
  it("never offers on the sample report", () =>
    expect(decideInstallOffer({ ...base, report: { status: "complete", sessionId: "sample-photosynthesis" } })).toBeNull());
  it.each(["idle", "priming", "listening", "interrupted", "stopping", "analysing", "failed"])(
    "never offers while status is %s",
    (status) => expect(decideInstallOffer({ ...base, status })).toBeNull(),
  );
  it("never offers on an insufficient or failed report", () => {
    expect(decideInstallOffer({ ...base, report: { status: "insufficient", sessionId: "s" } })).toBeNull();
    expect(decideInstallOffer({ ...base, report: { status: "failed", sessionId: "s" } })).toBeNull();
  });
});
