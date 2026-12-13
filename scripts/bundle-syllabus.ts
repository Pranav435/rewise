/**
 * npx tsx scripts/bundle-syllabus.ts [board:class ...]   (default: cbse:class-9 cbse:class-10)
 *
 * Reads a board's official syllabus documents (src/server/syllabus/sources.ts) with the same reader the Worker uses
 * (getSyllabus), and writes the result to src/server/syllabus/bundled-copies/<board>-<class>.json. Those copies ship in the
 * Worker, so the commonest boards and classes have their syllabus even when the board's site cannot be read from
 * Cloudflare (C12, 2026-12-13: CBSE Class 9 never loaded live, though its documents open fine from India).
 *
 * Run it again when a board publishes new documents (the URLs in sources.ts change every year). Needs:
 *  - `pdftotext` (poppler) for the PDFs' text, in place of the Worker's Workers AI conversion;
 *  - the Mac Studio's model at EVAL_LOCAL_URL (default http://localhost:18000/v1, over
 *    `ssh -N -L 18000:127.0.0.1:8000 studio`), with its JSON grammar as in production. Model EVAL_LOCAL_MODEL, else
 *    the server's first.
 * Every document is read in full or the class is not written: a partial syllabus would hide whole subjects.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSchema } from "../src/shared/account";
import { LevelSchema } from "../src/shared/level";
import { getSyllabus } from "../src/server/syllabus/service";
import { sourcesFor } from "../src/server/syllabus/sources";
import { createWorkersAiLlm, openAiTransport } from "../src/server/llm/workers-ai";

const baseUrl = process.env.EVAL_LOCAL_URL ?? "http://localhost:18000/v1";

async function modelName(): Promise<string> {
  if (process.env.EVAL_LOCAL_MODEL) return process.env.EVAL_LOCAL_MODEL;
  const res = await fetch(`${baseUrl}/models`);
  const body = (await res.json()) as { data?: Array<{ id: string }> };
  const id = body.data?.[0]?.id;
  if (!id) throw new Error(`no model at ${baseUrl}`);
  return id;
}

function pdfText(bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "rewise-syllabus-"));
  try {
    const file = join(dir, "doc.pdf");
    writeFileSync(file, bytes);
    return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const model = await modelName();
const llm = createWorkersAiLlm({ kind: "local", grammar: true, transport: openAiTransport({ baseUrl }), model, visionModel: model, timeoutMs: 300_000 });
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ["cbse:class-9", "cbse:class-10"];

for (const pair of wanted) {
  const [b, l] = pair.split(":");
  const board = BoardSchema.parse(b);
  const level = LevelSchema.parse(l);
  const failed: string[] = [];
  const result = await getSyllabus(
    board,
    level,
    {
      store: null,
      llm,
      mode: "live",
      fetch: (input, init) => fetch(input, init),
      pdfToText: async (bytes) => pdfText(bytes),
      log: (event, data) => {
        if (event === "syllabus.subject_failed") failed.push(String(data.subject));
      },
      now: Date.now,
      bundled: () => null,
    },
    "fetch",
  );
  const of = sourcesFor(board, level).length;
  if (result.status !== "ready" || failed.length > 0 || result.syllabus.subjects.length !== of) {
    console.error(`${pair}: not written (${result.status}; failed: ${failed.join(", ") || "none"})`);
    process.exitCode = 1;
    continue;
  }
  const out = `src/server/syllabus/bundled-copies/${board}-${level}.json`;
  writeFileSync(out, `${JSON.stringify(result.syllabus, null, 1)}\n`);
  const units = result.syllabus.subjects.map((s) => `${s.subject} ${s.units.length}`).join(", ");
  console.log(`${pair}: ${out} (${units} units)`);
}
