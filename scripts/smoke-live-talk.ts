/**
 * Live check of Talk it through's live voice (src/server/talk/live.ts, src/client/talk/live.ts): a token is minted
 * as /api/talk/live mints it (the same prompt, setup and token call; no syllabus) with GEMINI_API_KEY from .env, then
 * this connects to Gemini Live as the phone
 * does, lets Rewise open, asks one spoken question (macOS `say`, Indian English or Hindi voice), and reports the
 * timings and transcripts. Rewise's audio is written to a WAV per turn so a person can listen to the accent.
 *
 *   npx tsx scripts/smoke-live-talk.ts [out-dir] [--hindi] [--voice=Name]
 *
 * Needs macOS (`say`) and ffmpeg. Costs nothing on Gemini's free tier.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TutorRequest } from "@shared/api";
import type { Report } from "@shared/report";
import { tutorPrompt } from "../src/server/analysis/prompts";
import { tutorLanguage } from "../src/server/analysis/tutor";
import { LIVE_MODEL, LIVE_VOICE, liveLanguageCode, liveSetup, mintLiveToken } from "../src/server/talk/live";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--")) ?? "/tmp/rewise-live-smoke";
const hindi = args.includes("--hindi");
const voice = args.find((a) => a.startsWith("--voice="))?.slice(8);
mkdirSync(out, { recursive: true });

function env(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  try {
    for (const line of readFileSync(".env", "utf8").split("\n")) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m?.[1] === name && m[2] && !m[2].startsWith("your_")) return m[2];
    }
  } catch {
    // No .env.
  }
  return undefined;
}

const key = env("GEMINI_API_KEY");
if (!key) {
  console.error("GEMINI_API_KEY is not set in .env");
  process.exit(1);
}

const question = hindi
  ? "Chlorophyll green kyun hota hai? Mujhe samajh nahi aaya."
  : "Why is chlorophyll green? I didn't get that part.";
const sayVoice = hindi ? "Lekha" : "Rishi";

/** The question as 16 kHz PCM16 mono. */
function questionPcm(): Buffer {
  const aiff = join(out, "question.aiff");
  const raw = join(out, "question.raw");
  execFileSync("say", ["-v", sayVoice, "-o", aiff, question]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", aiff, "-f", "s16le", "-ac", "1", "-ar", "16000", raw]);
  return readFileSync(raw);
}

function wav(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const report = JSON.parse(readFileSync("fixtures/reports/g01-photosynthesis.report.json", "utf8")) as Report;
const request: TutorRequest = {
  level: "class-10",
  report,
  transcript: hindi
    ? "Photosynthesis mein plant sunlight use karke glucose banata hai, aur chlorophyll leaf mein hota hai. Matlab sunlight se energy milti hai aur carbon dioxide aur paani se glucose banta hai."
    : "Photosynthesis is when the plant uses sunlight to make glucose, and chlorophyll is in the leaf. So the energy comes from sunlight and glucose is made from carbon dioxide and water.",
  material: null,
  turns: [],
};
const started = Date.now();
const language = tutorLanguage(request);
const prompt = tutorPrompt(request, language, undefined, true);
const instruction = [prompt.system, ...prompt.content.flatMap((p) => (p.type === "text" ? [p.text] : []))].join("\n\n");
const languageCode = liveLanguageCode(language);
const model = env("GEMINI_LIVE_MODEL") ?? LIVE_MODEL;
const voiceName = voice ?? env("GEMINI_LIVE_VOICE") ?? LIVE_VOICE;
console.log(`model ${model}, voice ${voiceName}, languageCode ${languageCode}`);
const grant = await mintLiveToken(fetch, key, liveSetup({ model, voice: voiceName, languageCode, instruction }), Date.now());
console.log(`token: ${Date.now() - started} ms`);

const socket = new WebSocket(grant.url);
socket.binaryType = "arraybuffer";
const send = (m: unknown) => socket.send(JSON.stringify(m));
let turn = 0;
let turnStart = 0;
let firstAudio = 0;
let heard = "";
let said = "";
let audio: Buffer[] = [];
const results: Array<{ turn: number; firstAudioMs: number; heard: string; said: string; seconds: number }> = [];

const done = new Promise<void>((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("timed out")), 60_000);
  socket.addEventListener("open", () => send({ setup: { model: grant.model } }));
  socket.addEventListener("close", (e) => {
    clearTimeout(timeout);
    if (turn < 2) reject(new Error(`closed ${e.code} ${e.reason}`));
    else resolve();
  });
  socket.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data as ArrayBuffer);
    const m = JSON.parse(text);
    if (m.setupComplete) {
      console.log(`setup: ${Date.now() - started} ms`);
      turnStart = Date.now();
      send({ realtimeInput: { text: "[begin]" } });
    }
    const c = m.serverContent;
    if (!c) return;
    if (c.inputTranscription?.text) heard += c.inputTranscription.text;
    if (c.outputTranscription?.text) said += c.outputTranscription.text;
    for (const p of c.modelTurn?.parts ?? []) {
      if (p.inlineData?.data) {
        if (!firstAudio) firstAudio = Date.now();
        audio.push(Buffer.from(p.inlineData.data, "base64"));
      }
    }
    if (c.turnComplete) {
      const pcm = Buffer.concat(audio);
      writeFileSync(join(out, `rewise-${turn}.wav`), wav(pcm, 24_000));
      results.push({ turn, firstAudioMs: firstAudio - turnStart, heard: heard.trim(), said: said.trim(), seconds: pcm.length / 48_000 });
      turn++;
      heard = "";
      said = "";
      audio = [];
      firstAudio = 0;
      if (turn === 1) {
        // The student asks, as a phone would stream it: 100 ms chunks in real time, then a second of silence.
        const q = questionPcm();
        const pcm = Buffer.concat([q, Buffer.alloc(64_000)]);
        let i = 0;
        const tick = setInterval(() => {
          // Timed from the end of their words, as a student would feel it.
          if (i >= q.length && i - 3200 < q.length) turnStart = Date.now();
          if (i >= pcm.length) {
            clearInterval(tick);
            return;
          }
          send({ realtimeInput: { audio: { data: pcm.subarray(i, i + 3200).toString("base64"), mimeType: "audio/pcm;rate=16000" } } });
          i += 3200;
        }, 100);
      } else {
        socket.close(1000);
      }
    }
  });
});

try {
  await done;
} catch (e) {
  console.error(e);
}
for (const r of results) {
  console.log(`\nturn ${r.turn}: first audio ${r.firstAudioMs} ms after ${r.turn === 0 ? "the open signal" : "they stopped talking"}, ${r.seconds.toFixed(1)} s of voice`);
  if (r.heard) console.log(`  heard: ${r.heard}`);
  console.log(`  said:  ${r.said}`);
}
console.log(`\nWAVs in ${out}`);
