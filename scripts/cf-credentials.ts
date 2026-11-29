/**
 * Cloudflare account ID and API token for Workers AI REST calls from Node scripts (evals, smoke).
 * CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN when set, otherwise the wrangler login
 * (`wrangler auth token`, `wrangler whoami`). The token is never printed.
 */
import { execFileSync } from "node:child_process";

const wrangler = (...args: string[]): string =>
  execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

export function cloudflareCredentials(): { accountId: string; apiToken: string } {
  let apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!apiToken) {
    apiToken = wrangler("auth", "token").trim().split("\n").pop()?.trim();
    if (!apiToken) throw new Error("no Cloudflare token: run `npx wrangler login` or set CLOUDFLARE_API_TOKEN");
  }
  if (!accountId) {
    const ids = [...new Set(wrangler("whoami").match(/\b[0-9a-f]{32}\b/g) ?? [])];
    if (ids.length !== 1) throw new Error(`set CLOUDFLARE_ACCOUNT_ID (wrangler whoami shows ${ids.length} accounts)`);
    accountId = ids[0]!;
  }
  return { accountId, apiToken };
}
