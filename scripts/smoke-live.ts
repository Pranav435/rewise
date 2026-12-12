/**
 * npm run smoke:live
 * One real check per provider whose key is in .env (or the environment); others are skipped.
 *  - Deepgram: mint a short-lived token (/v1/auth/grant), stream fixtures/audio/fixture1.wav over the
 *    live WebSocket at real time with the app's own URL (deepgramLiveUrl), report the transcript and the % of key
 *    terms found (AC3 needs >= 90%). A formula said aloud counts in its spoken form: "C O two" is a faithful
 *    transcript of CO2.
 *  - Workers AI: one tiny structured call over the REST API (AI_MODEL, else the default), with the wrangler login
 *    or CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN.
 *  - Local model: with LOCAL_LLM_URL and LOCAL_LLM_TOKEN, the same structured call (JSON grammar, as in production)
 *    and a short text stream through tools/local-llm-gateway.py, timed.
 * Exit 0 when every attempted check passes.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { deepgramLiveUrl } from "../src/shared/speech";
import { downsample, parseWav } from "./wav";

const KEY_TERMS = ["photosynthesis", "sunlight", "CO2", "glucose", "oxygen", "roots", "stomata", "doubt"];
/** Spoken forms a key term may take in a transcript; any other term must appear as written. */
const SPOKEN_FORMS: Record<string, RegExp> = { CO2: /\bc\s?o\s?(?:2|two)\b|\bco₂/i };
const hasKeyTerm = (transcript: string, term: string): boolean =>
  SPOKEN_FORMS[term]?.test(transcript) ?? transcript.toLowerCase().includes(term.toLowerCase());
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
  const url = deepgramLiveUrl();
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
  const found = KEY_TERMS.filter((t) => hasKeyTerm(transcript, t));
  const percent = Math.round((found.length / KEY_TERMS.length) * 100);
  const missing = KEY_TERMS.filter((t) => !found.includes(t));
  const detail = `transcript: "${transcript}"\n    key terms: ${found.length}/${KEY_TERMS.length} (${percent}%)${missing.length ? `, missing: ${missing.join(", ")}` : ""}${err ? `\n    note: ${err}` : ""}`;
  return { name, status: percent >= AC3_MIN_PERCENT ? "passed" : "failed", detail };
}

async function checkWorkersAi(): Promise<Result> {
  const { cloudflareCredentials } = await import("./cf-credentials");
  const { createWorkersAiLlm, restTransport } = await import("../src/server/llm/workers-ai");
  const { toJsonSchema } = await import("../src/server/llm/json-schema");
  const { ANALYSIS_MODEL } = await import("../src/shared/config");
  const model = envVar("AI_MODEL") ?? ANALYSIS_MODEL;
  let neurons = 0;
  const schema = z.object({ answer: z.number() });
  const out = await createWorkersAiLlm({ transport: restTransport(cloudflareCredentials()), model, onUsage: (u) => (neurons = u.neurons ?? 0) }).structured({
    purpose: "smoke",
    system: "Answer arithmetic through the schema.",
    content: [{ type: "text", text: "What is 2+3?" }],
    schema,
    jsonSchema: toJsonSchema(schema),
    effort: "low",
    maxTokens: 2000,
  });
  return { name: "Workers AI", status: out.answer === 5 ? "passed" : "failed", detail: `${model} structured call returned ${JSON.stringify(out)} (${neurons.toFixed(1)} Neurons)` };
}

async function checkLocal(url: string, token: string): Promise<Result> {
  const { createWorkersAiLlm, openAiTransport } = await import("../src/server/llm/workers-ai");
  const { toJsonSchema } = await import("../src/server/llm/json-schema");
  const { LOCAL_MODEL } = await import("../src/shared/config");
  const model = envVar("LOCAL_LLM_MODEL") ?? LOCAL_MODEL;
  const llm = createWorkersAiLlm({ kind: "local", grammar: true, transport: openAiTransport({ baseUrl: url, headers: { authorization: `Bearer ${token}` } }), model });
  const schema = z.object({ answer: z.number() });
  let t = Date.now();
  const out = await llm.structured({
    purpose: "smoke",
    system: "Answer arithmetic through the schema.",
    content: [{ type: "text", text: "What is 2+3?" }],
    schema,
    jsonSchema: toJsonSchema(schema),
    effort: "low",
    maxTokens: 2000,
  });
  const structuredMs = Date.now() - t;
  t = Date.now();
  let text = "";
  let firstMs = 0;
  for await (const d of llm.streamText({ purpose: "smoke", system: "Be brief.", content: [{ type: "text", text: "Name the gas plants give out in sunlight, in one sentence." }], effort: "low", maxTokens: 1000 })) {
    if (!firstMs) firstMs = Date.now() - t;
    text += d;
  }
  const ok = out.answer === 5 && /oxygen/i.test(text);
  return {
    name: "Local model",
    status: ok ? "passed" : "failed",
    detail: `structured ${JSON.stringify(out)} in ${(structuredMs / 1000).toFixed(1)} s; stream first word ${(firstMs / 1000).toFixed(1)} s, "${text.trim().slice(0, 80)}"`,
  };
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
  results.push(await attempt("Workers AI", checkWorkersAi));
  const localUrl = envVar("LOCAL_LLM_URL");
  const localToken = envVar("LOCAL_LLM_TOKEN");
  results.push(
    localUrl && localToken && !localUrl.startsWith("your_") && !localToken.startsWith("your_")
      ? await attempt("Local model", () => checkLocal(localUrl, localToken))
      : { name: "Local model", status: "skipped", detail: "LOCAL_LLM_URL and LOCAL_LLM_TOKEN not set" },
  );

  for (const r of results) console.log(`${r.status.toUpperCase().padEnd(7)} ${r.name}: ${r.detail}`);
  const ran = results.filter((r) => r.status !== "skipped");
  console.log(ran.length === 0 ? "no live providers configured" : `ran: ${ran.map((r) => r.name).join(", ")}; skipped: ${results.filter((r) => r.status === "skipped").map((r) => r.name).join(", ") || "none"}`);
  process.exit(ran.some((r) => r.status === "failed") ? 1 : 0);
}

void main();
