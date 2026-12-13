import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// E2E_PORT lets a run avoid a port held by another process; default stays 4173.
const port = process.env.E2E_PORT ?? "4173";
// E2E_LIVE_TALK=1 (e2e/live-talk.spec.ts): speech and reports stay simulated, but Talk it through runs live on Gemini
// with GEMINI_API_KEY from .env, and the microphone asks it a question (E2E_FAKE_AUDIO).
const E2E_ENV =
  process.env.E2E_LIVE_TALK === "1"
    ? "FORCE_MOCK= DEEPGRAM_API_KEY= AI_OFFLINE=1 LOCAL_LLM_URL= LOCAL_LLM_TOKEN= GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET="
    : "FORCE_MOCK=1 GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET=";
const fakeAudio = resolve(process.env.E2E_FAKE_AUDIO ?? "fixtures/audio/fixture1.wav");
const chromiumArgs = [
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  `--use-file-for-fake-audio-capture=${fakeAudio}`,
];

const pixel = { ...devices["Pixel 7"], launchOptions: { args: chromiumArgs } };
const iphone = { ...devices["iPhone 14"] };
const AFTER_THE_REST = ["pixel-chromium", "iphone-webkit"];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  // Half the machine's cores (Playwright's default): on 10 cores the suite takes about half the time 2 workers took.
  // Time budgets run apart from the load (the -timing projects). E2E_WORKERS overrides the number.
  workers: process.env.E2E_WORKERS ?? "50%",
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    permissions: ["microphone"],
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    // Tests tagged @one-browser (e2e/helpers/test.ts ONE_BROWSER) do not depend on the engine and run on Pixel only.
    // Tests tagged @timing (TIMING) have a time budget and run in the -timing projects below.
    { name: "pixel-chromium", grepInvert: /@timing/, use: pixel },
    // One retry for WebKit only: on this machine Playwright's WebKit intermittently never completes the
    // Start-tap click dispatch (~6-15% of runs; never reproduced on a bare page). Retried passes are
    // reported as "flaky", not hidden. See docs/RUNLOG.md T+1:31. Real-iPhone check pending.
    { name: "iphone-webkit", retries: 1, grepInvert: /@one-browser|@timing/, use: iphone },
    // Time budgets are measured once every other test has finished, with nothing else running beside them: they
    // measure the app, not this machine's load. If a test above fails, these are skipped until it passes.
    { name: "pixel-chromium-timing", grep: /@timing/, dependencies: AFTER_THE_REST, use: pixel },
    { name: "iphone-webkit-timing", retries: 1, grep: /@timing/, grepInvert: /@one-browser/, dependencies: AFTER_THE_REST, use: iphone },
  ],
  webServer: {
    // FORCE_MOCK must be set at BUILD time: vite preview reads the .dev.vars copied into dist/ by the build.
    // Google keys from a developer's .env are blanked (scripts/sync-dev-vars.ts drops empty values): the tests
    // expect the button to say it is not set up.
    command: `${E2E_ENV} npm run build && ${E2E_ENV} npm run preview -- --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
