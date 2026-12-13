// Writes .dev.vars (read by wrangler / the Cloudflare Vite plugin) from .env, then lets the process
// environment override: `AI_MODEL=@cf/google/gemma-4-26b-a4b-it npm run serve:https`, `FORCE_MOCK=1 npm run build`
// (e2e tests). Empty values are dropped.
// NOTE: `vite build` copies .dev.vars into dist/<worker>/ and `vite preview` reads THAT copy, so this runs before
// every build (package.json "build") as well as before dev/preview.
//
// Not logged in to Cloudflare: Workers AI cannot be reached, so AI_OFFLINE=1 is written and reports run in demo
// mode instead of the dev server failing to start (vite.config.ts skips the remote connection; the Worker uses its
// fake reports). .dev.vars is local only: a deploy never carries it. `AI_OFFLINE=0 npm run dev` skips the check.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hasCloudflareLogin } from "./cloudflare-login";

const KEYS = [
  "DEEPGRAM_API_KEY",
  "AI_MODEL",
  // The Mac Studio's model (src/server/llm/select.ts). Both set: reports use it, Workers AI is the backup.
  "LOCAL_LLM_URL",
  "LOCAL_LLM_TOKEN",
  "LOCAL_LLM_MODEL",
  "FORCE_MOCK",
  "AI_OFFLINE",
  // Sign in with Google (src/server/accounts/oauth.ts). Blank: the button says it is not set up yet.
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  // Talk it through's live voice (src/server/talk/live.ts). Blank: the classic conversation.
  "GEMINI_API_KEY",
  "GEMINI_LIVE_MODEL",
  "GEMINI_LIVE_VOICE",
];
const vars = new Map<string, string>();

if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    // A "your_..." placeholder copied unchanged from .env.example counts as not set.
    if (m?.[1] && m[2] && KEYS.includes(m[1]) && !m[2].startsWith("your_")) vars.set(m[1], m[2]);
  }
}
for (const key of KEYS) {
  const value = process.env[key];
  if (value !== undefined) {
    if (value === "") vars.delete(key);
    else vars.set(key, value);
  }
}

// Mock builds never call Workers AI, CI never serves locally, and an explicit AI_OFFLINE wins.
const decided = vars.get("FORCE_MOCK") === "1" || !!process.env.CI || vars.has("AI_OFFLINE");
if (!decided && !hasCloudflareLogin()) {
  vars.set("AI_OFFLINE", "1");
  console.warn(
    [
      "",
      "  Not logged in to Cloudflare, so reports run in demo mode (example reports; Workers AI needs a login).",
      "  Sign-in, profiles and everything else work as usual. For real reports: npx wrangler login, then restart.",
      "",
    ].join("\n"),
  );
}
if (vars.get("AI_OFFLINE") === "0") vars.delete("AI_OFFLINE");

const out = [...vars].map(([k, v]) => `${k}=${v}`);
writeFileSync(".dev.vars", out.join("\n") + (out.length ? "\n" : ""));
