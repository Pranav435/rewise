// Writes .dev.vars (read by wrangler / the Cloudflare Vite plugin) from .env, then lets the process
// environment override: `AI_MODEL=@cf/google/gemma-4-26b-a4b-it npm run serve:https`, `FORCE_MOCK=1 npm run build`
// (e2e tests). Empty values are dropped.
// NOTE: `vite build` copies .dev.vars into dist/<worker>/ and `vite preview` reads THAT copy, so this runs before
// every build (package.json "build") as well as before dev/preview.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const KEYS = [
  "DEEPGRAM_API_KEY",
  "AI_MODEL",
  "FORCE_MOCK",
  // Sign in with Google / Microsoft (src/server/accounts/oauth.ts). Blank: that button says it is not set up yet.
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
  "MICROSOFT_TENANT",
];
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
