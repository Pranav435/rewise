import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// E2E_PORT lets a run avoid a port held by another process; default stays 4173.
const port = process.env.E2E_PORT ?? "4173";
const E2E_ENV = "FORCE_MOCK=1 GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET=";
const fakeAudio = resolve("fixtures/audio/fixture1.wav");
const chromiumArgs = [
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  `--use-file-for-fake-audio-capture=${fakeAudio}`,
];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  // Half the machine's cores (Playwright's default): 10 cores run the suite in about half the time 2 workers took,
  // with no new flakes. E2E_WORKERS overrides it where audio timing suffers under load.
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
    {
      name: "pixel-chromium",
      use: { ...devices["Pixel 7"], launchOptions: { args: chromiumArgs } },
    },
    // One retry for WebKit only: on this machine Playwright's WebKit intermittently never completes the
    // Start-tap click dispatch (~6-15% of runs; never reproduced on a bare page). Retried passes are
    // reported as "flaky", not hidden. See docs/RUNLOG.md T+1:31. Real-iPhone check pending.
    // Tests tagged @one-browser (e2e/helpers/test.ts ONE_BROWSER) do not depend on the engine and run on Pixel only.
    { name: "iphone-webkit", retries: 1, grepInvert: /@one-browser/, use: { ...devices["iPhone 14"] } },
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
