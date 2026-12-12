import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@shared": fileURLToPath(new URL("./src/shared", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "evals/**/*.test.ts", "scripts/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    // Node 25 gives every process a localStorage that warns when read; Node 22 has none. Tests in the node
    // environment must see the same globals on both, so it is off (jsdom files get jsdom's own).
    execArgv: ["--no-experimental-webstorage"],
  },
});
