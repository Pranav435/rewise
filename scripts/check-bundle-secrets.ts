// AC12: no key value and no provider key variable name anywhere in the built client bundle,
// and .env is ignored by git. Run after `npm run build`.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const DIST = "dist/client";
const NAMES = ["DEEPGRAM_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION", "CLOUDFLARE_API_TOKEN", "AI_MODEL", "FORCE_MOCK"];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

function envValues(): string[] {
  if (!existsSync(".env")) return [];
  const values: string[] = [];
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const value = (m[1] ?? "").replace(/^(['"])(.*)\1$/, "$2");
    if (value) values.push(value);
  }
  return values;
}

const failures: string[] = [];

if (!existsSync(DIST)) {
  console.error(`${DIST} does not exist. Run \`npm run build\` first.`);
  process.exit(1);
}

const needles = [...NAMES.map((n) => ({ label: n, text: n })), ...envValues().map((v, i) => ({ label: `.env value #${i + 1}`, text: v }))];
let files = 0;
for (const file of walk(DIST)) {
  files++;
  const buf = readFileSync(file);
  const text = buf.toString("latin1");
  for (const n of needles) {
    if (text.includes(n.text)) failures.push(`${file}: contains ${n.label}`);
  }
}

if (existsSync(".env")) {
  const ignored = spawnSync("git", ["check-ignore", "-q", ".env"]).status === 0;
  let tracked = "";
  try {
    tracked = execFileSync("git", ["ls-files", ".env"], { encoding: "utf8" }).trim();
  } catch {
    tracked = "";
  }
  if (!ignored && tracked === "") failures.push(".env is not ignored by git (git check-ignore -q .env failed)");
  if (tracked !== "") failures.push(".env is tracked by git");
}

console.log(`Scanned ${files} files in ${DIST} for ${needles.length} needles (${needles.length - NAMES.length} from .env).`);
if (failures.length > 0) {
  console.error(`FAIL (${failures.length}):\n${failures.map((f) => `  ${f}`).join("\n")}`);
  process.exit(1);
}
console.log("OK: no secrets in the client bundle; .env is ignored.");
