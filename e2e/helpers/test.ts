import { test as base, expect } from "@playwright/test";
import { installFakeMic } from "./fake-mic";

/**
 * Worker-scoped probe: does the browser's real getUserMedia({audio}) resolve at all?
 * On some machines headless Chromium never resolves it (OS mic permission); then every test goes
 * straight to the page-level WAV-fed fake instead of paying the 1500 ms race.
 */
export const test = base.extend<{ fakeMic: void; noVoiceDownload: void; audioClockAlive: boolean }, { micHung: boolean; audioClock: boolean }>({
  audioClock: [
    async ({ browser, browserName }, use, workerInfo) => {
      // Does WebAudio actually render? On some macOS setups headless Chromium reports "running" but
      // AudioContext.currentTime never advances, so no AudioWorklet (the app's capture path) can run.
      if (browserName !== "chromium") return use(true);
      const ctx = await browser.newContext({ baseURL: workerInfo.project.use.baseURL });
      let alive = false;
      try {
        const page = await ctx.newPage();
        await page.route("**/__e2e/probe", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>p</title>" }));
        await page.goto("/__e2e/probe");
        alive = await page.evaluate(async () => {
          const c = new AudioContext();
          await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 1000))]);
          await new Promise((r) => setTimeout(r, 700));
          return c.currentTime > 0.3;
        });
      } catch {
        alive = false;
      } finally {
        await ctx.close();
      }
      await use(alive);
    },
    { scope: "worker" },
  ],
  audioClockAlive: async ({ audioClock }, use) => use(audioClock),
  micHung: [
    async ({ browser, browserName }, use, workerInfo) => {
      if (browserName !== "chromium") return use(false);
      const ctx = await browser.newContext({ permissions: ["microphone"], baseURL: workerInfo.project.use.baseURL });
      let hung = false;
      try {
        const page = await ctx.newPage();
        await page.route("**/__e2e/probe", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>p</title>" }));
        await page.goto("/__e2e/probe");
        hung = await page.evaluate(
          () =>
            Promise.race([
              navigator.mediaDevices.getUserMedia({ audio: true }).then(
                (s) => (s.getTracks().forEach((t) => t.stop()), false),
                () => false,
              ),
              new Promise<boolean>((r) => setTimeout(() => r(true), 2500)),
            ]),
        );
      } catch {
        hung = false;
      } finally {
        await ctx.close();
      }
      await use(hung);
    },
    { scope: "worker" },
  ],
  noVoiceDownload: [
    async ({ context }, use) => {
      // The recap's neural voice downloads a 60-80 MB model from Hugging Face. Runs stay offline (the phone's voice
      // reads the recap) unless E2E_REAL_VOICE=1, which e2e/real-voice.spec.ts needs. WebKit does not route a
      // worker's own requests, so the voice worker's script is refused too.
      if (process.env.E2E_REAL_VOICE !== "1") {
        await context.route(/piper\.worker/, (r) => r.abort());
        await context.route("https://huggingface.co/**", (r) => r.abort());
      }
      await use();
    },
    { auto: true },
  ],
  fakeMic: [
    async ({ context, micHung, browserName }, use) => {
      if (browserName === "chromium") await installFakeMic(context, micHung);
      await use();
    },
    { auto: true },
  ],
});

export { expect };

/** Skip reason when the probe finds a frozen WebAudio clock (seen on a Mac whose Core Audio stopped responding). */
export const AUDIO_CLOCK_DEAD =
  "This machine's audio system is not rendering (AudioContext.currentTime stays 0), so no AudioWorklet can run. On macOS, restart Core Audio (sudo killall coreaudiod) or the Mac, then rerun.";

/**
 * For a test whose outcome does not depend on the browser engine (an HTTP check, app logic, plumbing): it runs on
 * Pixel (Chromium) only. Anything with a WebKit risk (layout, the back gesture, IndexedDB and reloads, focus, sheets,
 * audio, cookies) runs on both phones and must not carry this tag. playwright.config.ts leaves it out of iphone-webkit.
 */
export const ONE_BROWSER = { tag: "@one-browser" };

/**
 * For a test with a time budget (capture within 1 s of Start, a doubt counted within 2 s): it runs once every other
 * test has finished, so it measures the app and not this machine's load (playwright.config.ts, the -timing projects).
 * Beside four other workers AC1 took 1.2 s on WebKit; alone, about 180 ms.
 */
export const TIMING = { tag: "@timing" };
export const ONE_BROWSER_TIMING = { tag: ["@one-browser", "@timing"] };
