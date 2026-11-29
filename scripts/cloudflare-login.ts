/**
 * Is this machine logged in to Cloudflare? Workers AI (the reports) has no local simulator, so `vite dev` and
 * `vite preview` connect to the account; without a login that connection fails and takes the whole dev server down.
 * scripts/sync-dev-vars.ts asks this first and, when the answer is no, runs reports in demo mode instead.
 *
 * Asks wrangler itself (`wrangler auth token`), because a login may live in a file or in the OS keychain. The
 * token is never read: only the exit code. A yes is remembered for 12 hours so a logged-in start stays fast.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WRANGLER = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const CACHE = fileURLToPath(new URL("../node_modules/.cache/rewise/cloudflare-login.json", import.meta.url));
const REMEMBER_MS = 12 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20_000;

function rememberedYes(now: number): boolean {
  try {
    const { at } = JSON.parse(readFileSync(CACHE, "utf8")) as { at?: unknown };
    return typeof at === "number" && now - at < REMEMBER_MS;
  } catch {
    return false;
  }
}

function rememberYes(now: number): void {
  try {
    mkdirSync(dirname(CACHE), { recursive: true });
    writeFileSync(CACHE, JSON.stringify({ at: now }));
  } catch {
    /* no cache: the next start asks again */
  }
}

export function hasCloudflareLogin(env: NodeJS.ProcessEnv = process.env, now = Date.now()): boolean {
  if (env.CLOUDFLARE_API_TOKEN?.trim()) return true;
  if (rememberedYes(now)) return true;
  if (!existsSync(WRANGLER)) return false;
  const check = spawnSync(process.execPath, [WRANGLER, "auth", "token", "--json"], {
    stdio: "ignore",
    timeout: CHECK_TIMEOUT_MS,
    env: { ...env, WRANGLER_SEND_METRICS: "false" },
    windowsHide: true,
  });
  const yes = check.status === 0;
  if (yes) rememberYes(now);
  return yes;
}
