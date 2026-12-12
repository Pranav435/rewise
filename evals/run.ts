/**
 * Golden eval runner.
 *   npm run eval [-- --only g01,g03] [--sample N] [--llm workers-ai|local|fake] [--concurrency 2]
 * Default llm: workers-ai over the REST API, with CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN or the wrangler
 * login (scripts/cf-credentials.ts). AI_MODEL (env or .env) picks the text model, else ANALYSIS_MODEL.
 * --llm local: any OpenAI-compatible server at EVAL_LOCAL_URL (default http://localhost:18000/v1, the Mac Studio's
 * model over `ssh -O forward -L 18000:127.0.0.1:8000 studio`), model EVAL_LOCAL_MODEL or the server's first, with the
 * JSON grammar as in production (EVAL_LOCAL_GRAMMAR=0: schema in the prompt only).
 * Prints the Neurons used, against the free 10,000 a day.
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

type LlmChoice = "workers-ai" | "local" | "fake";

function parseArgs(argv: string[]) {
  const out: { only?: string[]; sample?: number; llm?: LlmChoice; concurrency: number } = { concurrency: 2 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => argv[++i] ?? "";
    if (a === "--only") out.only = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--sample") out.sample = Number(val());
    else if (a === "--llm") {
      const v = val();
      if (v !== "workers-ai" && v !== "local" && v !== "fake") throw new Error(`--llm must be workers-ai, local or fake (got "${v}")`);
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

const usage = { calls: 0, neurons: 0, promptTokens: 0, completionTokens: 0 };
/** Verdicts the needs changed from the model's own grade ("solid->partial": count), and evidence quotes rejected. */
const overruled: Record<string, number> = {};
const rejectedEvidence = { n: 0 };

async function makeLlm(choice: LlmChoice, model: string | undefined): Promise<LlmClient> {
  if (choice === "fake") {
    const { createFakeLlm } = await import("../src/server/llm/fake");
    return createFakeLlm({ delayMs: 0 });
  }
  const { createWorkersAiLlm, restTransport, openAiTransport } = await import("../src/server/llm/workers-ai");
  const onUsage = (u: { neurons?: number; promptTokens?: number; completionTokens?: number }) => {
    usage.calls++;
    usage.neurons += u.neurons ?? 0;
    usage.promptTokens += u.promptTokens ?? 0;
    usage.completionTokens += u.completionTokens ?? 0;
  };
  if (choice === "local") {
    const baseUrl = process.env.EVAL_LOCAL_URL || "http://localhost:18000/v1";
    let localModel = process.env.EVAL_LOCAL_MODEL;
    if (!localModel) {
      const list = (await (await fetch(`${baseUrl}/models`)).json()) as { data?: Array<{ id?: string }> };
      localModel = list.data?.[0]?.id;
      if (!localModel) throw new Error(`no model listed at ${baseUrl}/models`);
    }
    console.log(`local model: ${localModel} at ${baseUrl}`);
    const grammar = process.env.EVAL_LOCAL_GRAMMAR !== "0";
    console.log(`structured output: ${grammar ? "response_format json_schema (grammar)" : "schema in the prompt only"}`);
    return createWorkersAiLlm({ kind: "local", transport: openAiTransport({ baseUrl }), model: localModel, visionModel: localModel, grammar, onUsage });
  }
  const { cloudflareCredentials } = await import("../scripts/cf-credentials");
  return createWorkersAiLlm({ transport: restTransport(cloudflareCredentials()), ...(model ? { model } : {}), onUsage });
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
    const log = (event: string, data: Record<string, number | string | boolean>) => {
      // A report the deadline cut short (REPORT_DEADLINE_MS) scores lower for time, not for its verdicts: say so.
      if (event === "analysis.failed" || event === "analysis.deadline") console.log(`  ${fixture.id}: ${event} ${JSON.stringify(data)}`);
      // Where a verdict came from: the needs overruling the model's own grade, and quotes the evidence check threw out.
      if (event === "topic.verdict_from_needs") {
        const key = `${data.model}->${data.needs}`;
        overruled[key] = (overruled[key] ?? 0) + 1;
      }
      if (event === "analysis.done" && typeof data.rejected === "number") rejectedEvidence.n += data.rejected;
    };
    for await (const ev of analyseSession(request, { llm, log })) {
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
  for (const b of s.beyondLevel) console.log(`  BEYOND LEVEL: ${clip(b)}`);
  for (const f of s.exactFailures) console.log(`  exact: ${f}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const model = process.env.AI_MODEL || readDotEnv().AI_MODEL || undefined;
  const choice: LlmChoice = args.llm ?? "workers-ai";
  const all = loadFixtures();
  const fixtures = pick(all, args.only, args.sample);
  const partial = fixtures.length < all.length;
  console.log(`Eval: ${fixtures.length}/${all.length} fixtures via ${choice}, concurrency ${args.concurrency}${choice === "workers-ai" ? ` (${model ?? "default model"})` : ""}`);

  const llm = await makeLlm(choice, model);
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
  if (usage.calls > 0) {
    const ms = outcomes.map((o) => o.ms).sort((a, b) => a - b);
    const median = ms[Math.floor(ms.length / 2)]!;
    console.log(`Time per report: median ${(median / 1000).toFixed(1)} s, max ${(ms[ms.length - 1]! / 1000).toFixed(1)} s; ${usage.calls} calls, ${usage.promptTokens} prompt + ${usage.completionTokens} completion tokens`);
  }
  const changed = Object.entries(overruled);
  console.log(`Verdicts the needs changed from the model's grade: ${changed.length ? changed.map(([k, v]) => `${k} ${v}`).join(", ") : "none"}; evidence quotes rejected: ${rejectedEvidence.n}`);
  if (usage.neurons > 0) {
    const perReport = usage.neurons / fixtures.length;
    console.log(`Neurons: ${usage.neurons.toFixed(0)} over ${usage.calls} calls, ${perReport.toFixed(0)} per report: about ${Math.floor(10_000 / perReport)} reports a day on the free 10,000`);
  }

  mkdirSync("evals/results", { recursive: true });
  const file = join("evals/results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        ranAt: new Date().toISOString(),
        llm: choice,
        model: choice === "local" ? process.env.EVAL_LOCAL_MODEL ?? "local default" : (model ?? "default"),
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
