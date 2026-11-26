// Copies non-empty KEY=value lines from .env to .dev.vars (read by wrangler / the Cloudflare Vite plugin).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const KEYS = ["DEEPGRAM_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_BRIDGE_URL"];
if (existsSync(".env")) {
  const out: string[] = [];
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && m[2] && KEYS.includes(m[1])) out.push(`${m[1]}=${m[2]}`);
  }
  writeFileSync(".dev.vars", out.join("\n") + (out.length ? "\n" : ""));
}
