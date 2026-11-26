/**
 * npm run fixtures:audio
 * Generates fixtures/audio/fixture1.wav (fixture 1's two lines, macOS `say`, Indian English voice,
 * 16-bit LE PCM mono 48 kHz, 1 s silence before and 2 s after) and fixtures/audio/silence.wav (5 s).
 * Chromium's --use-file-for-fake-audio-capture loops the file.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeWav, parseWav } from "./wav";

const RATE = 48_000;

function installedVoices(): string {
  return execFileSync("say", ["-v", "?"], { encoding: "utf8" });
}

function pickVoice(): string | null {
  const list = installedVoices();
  for (const v of ["Rishi", "Aman"]) if (new RegExp(`^${v}\\b`, "m").test(list)) return v;
  return null;
}

const fixture = JSON.parse(readFileSync("evals/golden/g01-photosynthesis.json", "utf8")) as { lines: string[] };
const text = fixture.lines.join(" ");
const voice = pickVoice();
const dir = mkdtempSync(join(tmpdir(), "rewise-audio-"));
try {
  const aiff = join(dir, "say.aiff");
  const wav = join(dir, "say.wav");
  execFileSync("say", [...(voice ? ["-v", voice] : []), "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", aiff, wav]);
  const speech = parseWav(readFileSync(wav));
  if (speech.sampleRate !== RATE || speech.channels !== 1) throw new Error(`unexpected format ${speech.sampleRate} Hz x${speech.channels}`);
  const lead = new Int16Array(RATE * 1);
  const tail = new Int16Array(RATE * 2);
  const all = new Int16Array(lead.length + speech.samples.length + tail.length);
  all.set(speech.samples, lead.length);
  mkdirSync("fixtures/audio", { recursive: true });
  writeFileSync("fixtures/audio/fixture1.wav", encodeWav({ sampleRate: RATE, channels: 1, samples: all }));
  writeFileSync("fixtures/audio/silence.wav", encodeWav({ sampleRate: RATE, channels: 1, samples: new Int16Array(RATE * 5) }));
  console.log(`voice: ${voice ?? "system default"}; fixture1.wav ${(all.length / RATE).toFixed(1)} s; silence.wav 5.0 s`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
