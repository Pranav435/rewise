import { expect, test } from "./helpers/test";
import { onboard, openNewSession, peekUntil, waitForReport } from "./helpers/steps";

interface Log {
  play: number[];
  start: number[];
  connect: number[];
  speak: number[];
  notify: number[];
  dialog: number[];
  live: number[];
}

function instrument() {
  const log: Log = { play: [], start: [], connect: [], speak: [], notify: [], dialog: [], live: [] };
  (window as unknown as { __log: Log }).__log = log;
  const now = () => performance.now();
  (window as unknown as { __now: () => number }).__now = now;
  const wrap = <T extends object>(proto: T | undefined, name: string, bucket: number[]) => {
    const orig = proto && (proto as Record<string, unknown>)[name];
    if (typeof orig !== "function") return;
    (proto as Record<string, unknown>)[name] = function (this: unknown, ...a: unknown[]) {
      bucket.push(now());
      return (orig as (...x: unknown[]) => unknown).apply(this, a);
    };
  };
  wrap(HTMLMediaElement.prototype, "play", log.play);
  const g = globalThis as unknown as Record<string, { prototype: object } | undefined>;
  wrap(g.AudioBufferSourceNode?.prototype, "start", log.start);
  wrap(g.OscillatorNode?.prototype, "start", log.start);
  const connect = g.AudioNode?.prototype as Record<string, unknown> | undefined;
  const origConnect = connect?.connect as ((...x: unknown[]) => unknown) | undefined;
  if (connect && origConnect) {
    connect.connect = function (this: unknown, dest: unknown, ...rest: unknown[]) {
      const Dest = (globalThis as unknown as { AudioDestinationNode?: new () => unknown }).AudioDestinationNode;
      if (Dest && dest instanceof (Dest as unknown as typeof Object)) log.connect.push(now());
      return origConnect.call(this, dest, ...rest);
    };
  }
  if ("speechSynthesis" in window) wrap(window.speechSynthesis, "speak", log.speak);
  if ("Notification" in window) {
    wrap(Notification as unknown as object, "requestPermission", log.notify);
    const Orig = Notification;
    const Wrapped = function (this: unknown, title: string, opts?: NotificationOptions) {
      log.notify.push(now());
      return new Orig(title, opts);
    } as unknown as typeof Notification;
    Object.assign(Wrapped, Orig);
    Wrapped.prototype = Orig.prototype;
    (window as unknown as { Notification: unknown }).Notification = Wrapped;
  }
  for (const n of ["alert", "confirm", "prompt"] as const) {
    const orig = window[n].bind(window) as (...x: unknown[]) => unknown;
    (window as unknown as Record<string, unknown>)[n] = (...a: unknown[]) => {
      log.dialog.push(now());
      return orig(...a);
    };
  }
  const SEL = '[aria-live], [role="status"], [role="alert"], [role="log"], #rewise-announcer';
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      const el = r.target instanceof Element ? r.target : r.target.parentElement;
      if (el?.closest(SEL)) log.live.push(now());
    }
  });
  const opts = {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-live", "aria-atomic", "aria-label", "role", "aria-busy", "hidden"],
  };
  const attach = () => observer.observe(document.documentElement, opts);
  attach();
}

test("AC2: silence while listening", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.type());
    await d.dismiss();
  });
  await page.addInitScript(instrument);
  await onboard(page, "/?fixture=g15-heart-doubt-negation&speech=fast");
  await openNewSession(page);
  await page.getByRole("button", { name: "Start session" }).click();
  await expect(page.getByText("Listening", { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  const t0 = await page.evaluate(() => (window as unknown as { __now: () => number }).__now());
  await peekUntil(page, "valves");
  // at least three segments in Peek (recent shows the last four)
  await expect(page.locator("#peek-panel p")).toHaveCount(4);
  await expect(page.getByText("1 doubt parked")).toBeVisible();
  const t1 = await page.evaluate(() => (window as unknown as { __now: () => number }).__now());
  const log = await page.evaluate(() => (window as unknown as { __log: Log }).__log);
  const within = (xs: number[]) => xs.filter((t) => t >= t0 && t <= t1).length;
  expect.soft(within(log.play), "media play()").toBe(0);
  expect.soft(within(log.start), "buffer/oscillator start()").toBe(0);
  expect.soft(within(log.connect), "connects to ctx.destination").toBe(0);
  expect.soft(within(log.speak), "speechSynthesis.speak").toBe(0);
  expect.soft(within(log.notify), "notifications").toBe(0);
  expect.soft(within(log.dialog), "alert/confirm/prompt").toBe(0);
  expect.soft(within(log.live), "live-region mutations").toBe(0);
  await page.getByRole("button", { name: "Stop session" }).click();
  await waitForReport(page);
  expect(dialogs, "native dialogs").toEqual([]);
});
