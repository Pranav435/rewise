import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasCloudflareLogin } from "./cloudflare-login";

describe("Cloudflare login check", () => {
  it("an API token in the environment counts as a login, without asking wrangler", () => {
    const started = Date.now();
    expect(hasCloudflareLogin({ CLOUDFLARE_API_TOKEN: "token" })).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("sync-dev-vars", () => {
  const script = fileURLToPath(new URL("./sync-dev-vars.ts", import.meta.url));
  const tsx = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rewise-devvars-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (env: Record<string, string>) => {
    const base: NodeJS.ProcessEnv = { ...process.env };
    for (const key of ["CLOUDFLARE_API_TOKEN", "AI_OFFLINE", "FORCE_MOCK", "CI"]) delete base[key];
    const result = spawnSync(process.execPath, [tsx, script], { cwd: dir, env: { ...base, ...env }, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return { vars: readFileSync(join(dir, ".dev.vars"), "utf8"), warning: result.stderr };
  };

  it("mock builds and an explicit AI_OFFLINE skip the login check", () => {
    writeFileSync(join(dir, ".env"), "DEEPGRAM_API_KEY=k\n");
    expect(run({ FORCE_MOCK: "1" }).vars).toBe("DEEPGRAM_API_KEY=k\nFORCE_MOCK=1\n");
    expect(run({ AI_OFFLINE: "1" }).vars).toBe("DEEPGRAM_API_KEY=k\nAI_OFFLINE=1\n");
    expect(run({ AI_OFFLINE: "0" }).vars).toBe("DEEPGRAM_API_KEY=k\n");
  });

  it("with a Cloudflare token, reports stay live", () => {
    const { vars, warning } = run({ CLOUDFLARE_API_TOKEN: "token" });
    expect(vars).not.toContain("AI_OFFLINE");
    expect(warning).not.toContain("Not logged in");
  });
});
