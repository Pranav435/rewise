import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const fakeAudio = resolve("fixtures/audio/fixture1.wav");
const chromiumArgs = [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  ...(existsSync(fakeAudio) ? [`--use-file-for-fake-audio-capture=${fakeAudio}`] : []),
];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:4173",
    permissions: ["microphone"],
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "pixel-chromium",
      use: { ...devices["Pixel 7"], launchOptions: { args: chromiumArgs } },
    },
    { name: "iphone-webkit", use: { ...devices["iPhone 14"] } },
  ],
  webServer: {
    command: "npm run build && npm run preview -- --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
