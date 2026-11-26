/**
 * npm run smoke:live
 * One real check per provider whose key is in .env (or the environment); others are skipped.
 *  - Deepgram: mint a short-lived token (/v1/auth/grant), stream fixtures/audio/fixture1.wav over the
 *    live WebSocket at real time, report the transcript and the % of key terms found (AC3 needs >= 90%).
 *  - Anthropic: one tiny structured call.
 *  - Bridge (if reachable): GET /health.
 * Exit 0 when every attempted check passes.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { DEEPGRAM_LIVE_PARAMS } from "../src/shared/speech";
import { downsample, parseWav } from "./wav";

const KEY_TERMS = ["photosynthesis", "sunlight", "CO2", "glucose", "oxygen", "roots", "stomata", "doubt"];
const AC3_MIN_PERCENT = 90;

function readDotEnv(): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!existsSync(".env")) return vars;
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1]) vars[m[1]] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return vars;
}
const dotenv = readDotEnv();
const envVar = (name: string): string | undefined => process.env[name] || dotenv[name] || undefined;

interface Result {
  name: string;
  status: "passed" | "failed" | "skipped";
  detail: string;
}

async function checkDeepgram(apiKey: string): Promise<Result> {
  const name = "Deepgram";
  const grant = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: { Authorization: `Token ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ ttl_seconds: 60 }),
  });
  if (!grant.ok) return { name, status: "failed", detail: `token grant failed: HTTP ${grant.status} (key needs Member role or higher)` };
  const { access_token: token } = (await grant.json()) as { access_token?: string };
  if (!token) return { name, status: "failed", detail: "token grant returned no access_token" };

  const wav = parseWav(readFileSync("fixtures/audio/fixture1.wav"));
  const pcm = wav.sampleRate === 16_000 ? wav.samples : downsample(wav.samples, wav.sampleRate / 16_000);
  const url = `wss://api.deepgram.com/v1/listen?${new URLSearchParams(DEEPGRAM_LIVE_PARAMS).toString()}`;
  const finals: string[] = [];
  const socket = new WebSocket(url, ["bearer", token]);

  const closed = new Promise<string | null>((resolve) => {
    socket.addEventListener("error", () => resolve("WebSocket error"));
    socket.addEventListener("close", () => resolve(null));
    socket.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; is_final?: boolean; channel?: { alternatives?: { transcript?: string }[] } };
        const t = msg.channel?.alternatives?.[0]?.transcript;
        if (msg.type === "Results" && msg.is_final && t) finals.push(t);
      } catch {
        /* ignore non-JSON */
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("could not open the Deepgram WebSocket")));
  });

  const frame = 1_600; // 100 ms at 16 kHz
  for (let i = 0; i < pcm.length; i += frame) {
    const chunk = pcm.subarray(i, i + frame);
    socket.send(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice());
    await new Promise((r) => setTimeout(r, 100));
  }
  socket.send(JSON.stringify({ type: "CloseStream" }));
  const err = await Promise.race([closed, new Promise<string | null>((r) => setTimeout(() => r("timed out waiting for final results"), 10_000))]);
  socket.close();

  const transcript = finals.join(" ");
  const lower = transcript.toLowerCase();
  const found = KEY_TERMS.filter((t) => lower.includes(t.toLowerCase()));
  const percent = Math.round((found.length / KEY_TERMS.length) * 100);
  const missing = KEY_TERMS.filter((t) => !found.includes(t));
  const detail = `transcript: "${transcript}"\n    key terms: ${found.length}/${KEY_TERMS.length} (${percent}%)${missing.length ? `, missing: ${missing.join(", ")}` : ""}${err ? `\n    note: ${err}` : ""}`;
  return { name, status: percent >= AC3_MIN_PERCENT ? "passed" : "failed", detail };
}

async function checkAnthropic(apiKey: string): Promise<Result> {
  const { createAnthropicLlm } = await import("../src/server/llm/anthropic");
  const schema = z.object({ answer: z.number() });
  const out = await createAnthropicLlm({ apiKey }).structured({
    purpose: "smoke",
    system: "Answer arithmetic through the schema.",
    content: [{ type: "text", text: "What is 2+3?" }],
    schema,
    jsonSchema: z.toJSONSchema(schema) as Record<string, unknown>,
    effort: "low",
    maxTokens: 200,
  });
  return { name: "Anthropic", status: out.answer === 5 ? "passed" : "failed", detail: `structured call returned ${JSON.stringify(out)}` };
}

async function checkBridge(): Promise<Result | null> {
  const base = (envVar("CLAUDE_BRIDGE_URL") ?? `http://127.0.0.1:${process.env.BRIDGE_PORT ?? 8790}`).replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { ok?: boolean; via?: string };
    return { name: "Bridge", status: res.ok && body.ok === true ? "passed" : "failed", detail: `${base}/health -> ${JSON.stringify(body)}` };
  } catch {
    return null;
  }
}

async function attempt(name: string, fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    return { name, status: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
}

async function main(): Promise<void> {
  const results: Result[] = [];
  const dg = envVar("DEEPGRAM_API_KEY");
  results.push(dg ? await attempt("Deepgram", () => checkDeepgram(dg)) : { name: "Deepgram", status: "skipped", detail: "DEEPGRAM_API_KEY not set" });
  const an = envVar("ANTHROPIC_API_KEY");
  results.push(an ? await attempt("Anthropic", () => checkAnthropic(an)) : { name: "Anthropic", status: "skipped", detail: "ANTHROPIC_API_KEY not set" });
  const bridge = await checkBridge();
  results.push(bridge ?? { name: "Bridge", status: "skipped", detail: "not reachable (start it with npm run bridge)" });

  for (const r of results) console.log(`${r.status.toUpperCase().padEnd(7)} ${r.name}: ${r.detail}`);
  const ran = results.filter((r) => r.status !== "skipped");
  console.log(ran.length === 0 ? "no live providers configured" : `ran: ${ran.map((r) => r.name).join(", ")}; skipped: ${results.filter((r) => r.status === "skipped").map((r) => r.name).join(", ") || "none"}`);
  process.exit(ran.some((r) => r.status === "failed") ? 1 : 0);
}

void main();
