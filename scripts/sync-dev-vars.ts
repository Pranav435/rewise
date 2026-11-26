// Writes .dev.vars (read by wrangler / the Cloudflare Vite plugin) from .env, then lets the
// process environment override: `CLAUDE_BRIDGE_URL=http://127.0.0.1:8790 npm run preview`,
// `FORCE_MOCK=1 npm run preview` (e2e tests). Empty values are dropped.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const KEYS = ["DEEPGRAM_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_BRIDGE_URL", "FORCE_MOCK"];
const vars = new Map<string, string>();

if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && m[2] && KEYS.includes(m[1])) vars.set(m[1], m[2]);
  }
}
for (const key of KEYS) {
  const value = process.env[key];
  if (value !== undefined) {
    if (value === "") vars.delete(key);
    else vars.set(key, value);
  }
}

const out = [...vars].map(([k, v]) => `${k}=${v}`);
writeFileSync(".dev.vars", out.join("\n") + (out.length ? "\n" : ""));
