/**
 * Golden eval runner.
 *   npm run eval [-- --only g01,g03] [--sample N] [--llm gemini|fake] [--concurrency 2]
 * Default llm: gemini when GEMINI_API_KEY is set (env or .env); without it, pass --llm fake or the run fails.
 * GEMINI_MODEL (env or .env) picks the model, else ANALYSIS_MODEL.
 * Exits 1 when the gate fails. Results (reports, scores, timings; no secrets) go to evals/results/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyseSession } from "../src/server/analysis/pipeline";
import type { LlmClient } from "../src/shared/llm";
import type { Report } from "../src/shared/report";
import { buildRequest, loadFixtures } from "./load";
import { computeGate, scoreFixture, type FixtureScore } from "./score";
import type { GoldenFixture } from "./types";

type LlmChoice = "gemini" | "fake";

function parseArgs(argv: string[]) {
  const out: { only?: string[]; sample?: number; llm?: LlmChoice; concurrency: number } = { concurrency: 2 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => argv[++i] ?? "";
    if (a === "--only") out.only = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--sample") out.sample = Number(val());
    else if (a === "--llm") {
      const v = val();
      if (v !== "gemini" && v !== "fake") throw new Error(`--llm must be gemini or fake (got "${v}")`);
      out.llm = v;
    } else if (a === "--concurrency") out.concurrency = Math.max(1, Number(val()) || 1);
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function readDotEnv(): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!existsSync(".env")) return vars;
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1]) vars[m[1]] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return vars;
}

async function makeLlm(choice: LlmChoice, apiKey: string | undefined, model: string | undefined): Promise<LlmClient> {
  if (choice === "fake") {
    const { createFakeLlm } = await import("../src/server/llm/fake");
    return createFakeLlm({ delayMs: 0 });
  }
  if (!apiKey) throw new Error("the eval needs GEMINI_API_KEY (in .env or the environment), or --llm fake for a plumbing check");
  const { createGeminiLlm } = await import("../src/server/llm/gemini");
  return createGeminiLlm({ apiKey, ...(model ? { model } : {}) });
}

function pick(all: GoldenFixture[], only?: string[], sample?: number): GoldenFixture[] {
  let list = all;
  if (only) {
    list = all.filter((f) => only.some((o) => f.id === o || f.id.startsWith(o)));
    const missing = only.filter((o) => !all.some((f) => f.id === o || f.id.startsWith(o)));
    if (missing.length > 0) throw new Error(`no fixture matches: ${missing.join(", ")}`);
  }
  if (sample !== undefined && Number.isFinite(sample) && sample > 0 && sample < list.length) {
    const step = list.length / sample;
    list = Array.from({ length: sample }, (_, i) => list[Math.floor(i * step)]!);
  }
  return list;
}

interface Outcome {
  fixture: GoldenFixture;
  report: Report;
  error: string | null;
  ms: number;
  score: FixtureScore;
}

async function runOne(fixture: GoldenFixture, llm: LlmClient): Promise<Outcome> {
  const request = buildRequest(fixture);
  const started = Date.now();
  let report: Report | null = null;
  let error: string | null = null;
  try {
    for await (const ev of analyseSession(request, { llm })) {
      if (ev.type === "done") report = ev.report;
      else if (ev.type === "error") error = `${ev.error.error}: ${ev.error.message}`;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  if (!report) {
    error ??= "pipeline ended without a done event";
    report = { sessionId: request.sessionId, status: "failed", durationMs: request.durationMs, topics: [], doubts: [], gaps: [] };
  }
  return { fixture, report, error, ms: Date.now() - started, score: scoreFixture(fixture, report) };
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]!);
      }
    }),
  );
  return results;
}

const mark = (ok: boolean) => (ok ? "ok  " : "FAIL");
const clip = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function printOutcome(o: Outcome): void {
  const s = o.score;
  console.log(`\n=== ${o.fixture.id} (${(o.ms / 1000).toFixed(1)} s) status: expected ${s.expectedStatus}, got ${s.gotStatus} ${mark(s.statusOk)}${s.exact === null ? "" : `  exact: ${s.exact ? "yes" : "NO"}`}`);
  if (o.error) console.log(`  pipeline error: ${o.error}`);
  for (const t of s.unmatchedTopics) console.log(`  topic not found: ${t}`);
  for (const k of s.keyPoints) {
    const exp = k.expectedVerdicts.join("|");
    const got = k.got ? `${k.got.verdict} <- ${clip(k.got.statement)}` : "NOT FOUND";
    const extras = [k.sourceOk === false ? "source!" : "", k.correctionOk === false ? "correction!" : ""].filter(Boolean).join(" ");
    console.log(`  ${mark(k.agrees)} ${clip(k.label, 60)} | expected ${exp} | got ${got} ${extras}`);
  }
  for (const w of s.falseWrong) console.log(`  FALSE WRONG: ${clip(w)}`);
  if (s.noWrongViolations > 0) console.log(`  noWrong violated: ${s.noWrongViolations} wrong verdict(s)`);
  for (const d of s.doubts) console.log(`  ${mark(d.found)} doubt ${clip(d.label, 50)} | ${d.found ? `found "${clip(d.gotQuestion ?? "", 60)}", answer ${d.answerOk ? "ok" : "CHECK FAILED"}` : "MISSED"}`);
  for (const q of s.falseDoubts) console.log(`  FALSE DOUBT: ${clip(q)}`);
  for (const f of s.exactFailures) console.log(`  exact: ${f}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dotenv = readDotEnv();
  const apiKey = process.env.GEMINI_API_KEY || dotenv.GEMINI_API_KEY || undefined;
  const model = process.env.GEMINI_MODEL || dotenv.GEMINI_MODEL || undefined;
  const choice: LlmChoice = args.llm ?? "gemini";
  const all = loadFixtures();
  const fixtures = pick(all, args.only, args.sample);
  const partial = fixtures.length < all.length;
  console.log(`Eval: ${fixtures.length}/${all.length} fixtures via ${choice}, concurrency ${args.concurrency}${choice === "gemini" ? ` (${model ?? "default model"})` : ""}`);

  const llm = await makeLlm(choice, apiKey, model);
  const outcomes = await pool(fixtures, args.concurrency, async (f) => {
    const o = await runOne(f, llm);
    console.log(`done ${f.id} in ${(o.ms / 1000).toFixed(1)} s`);
    return o;
  });

  for (const o of outcomes) printOutcome(o);
  const gate = computeGate(outcomes.map((o) => o.score));
  console.log(`\n--- Gate${partial ? " (PARTIAL run: thresholds computed over the fixtures run only)" : ""} ---`);
  for (const c of gate.checks) console.log(`${mark(c.pass)} ${c.name}: ${c.detail}`);
  console.log(gate.pass ? "GATE PASSED" : "GATE FAILED");

  mkdirSync("evals/results", { recursive: true });
  const file = join("evals/results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        ranAt: new Date().toISOString(),
        llm: choice,
        partial,
        fixtures: outcomes.map((o) => ({ id: o.fixture.id, ms: o.ms, error: o.error, report: o.report, score: o.score })),
        gate,
      },
      null,
      2,
    ),
  );
  console.log(`Results written to ${file}`);
  process.exit(gate.pass ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
