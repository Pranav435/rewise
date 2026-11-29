import { describe, expect, it } from "vitest";
import { BoardSchema } from "@shared/account";
import { LevelSchema } from "@shared/level";
import type { LlmClient, LlmStructuredRequest } from "@shared/llm";
import { createMemoryStore } from "../accounts/store";
import { getSyllabus, type SyllabusDeps } from "./service";
import { SYLLABUS_SOURCES, sourcesFor } from "./sources";

describe("syllabus sources", () => {
  it("every entry names a real board and class, and an https document on the board's site", () => {
    for (const s of SYLLABUS_SOURCES) {
      expect(BoardSchema.safeParse(s.board).success, s.url).toBe(true);
      expect(s.levels.length, s.url).toBeGreaterThan(0);
      for (const l of s.levels) expect(LevelSchema.safeParse(l).success, s.url).toBe(true);
      expect(new URL(s.url).protocol, s.url).toBe("https:");
      expect(s.title.length, s.url).toBeGreaterThan(0);
    }
  });

  it("one document per subject for each board and class", () => {
    const seen = new Set<string>();
    for (const s of SYLLABUS_SOURCES)
      for (const l of s.levels) {
        const key = `${s.board}|${l}|${s.subject}|${s.url}`;
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
      }
  });

  it("covers the main boards' core classes", () => {
    for (const [board, level] of [
      ["cbse", "class-10"],
      ["cbse", "class-12"],
      ["cbse", "class-6"],
      ["cisce", "class-10"],
      ["cisce", "class-11"],
      ["cambridge", "class-9"],
      ["nios", "class-12"],
    ] as const)
      expect(sourcesFor(board, level).length, `${board} ${level}`).toBeGreaterThanOrEqual(4);
    expect(sourcesFor("ib", "class-11")).toEqual([]);
  });
});

describe("reading a syllabus", () => {
  const SYLLABUS_HTML = `<html><body><main><h1>Science Class X</h1>${"<p>Unit I Chemical Substances: nature and behaviour. Chemical reactions, acids, bases and salts.</p>".repeat(8)}</main></body></html>`;

  function deps(overrides: Partial<SyllabusDeps> = {}) {
    const calls: Array<LlmStructuredRequest<unknown>> = [];
    let fetches = 0;
    const llm: LlmClient = {
      kind: "fake",
      async structured<T>(request: LlmStructuredRequest<T>): Promise<T> {
        calls.push(request as LlmStructuredRequest<unknown>);
        return { units: [{ title: "Chemical Substances", topics: ["Acids, bases and salts"] }] } as T;
      },
      async *streamText() {
        yield "";
      },
    };
    const d: SyllabusDeps = {
      store: createMemoryStore(),
      llm,
      mode: "live",
      fetch: (async () => {
        fetches++;
        return new Response(SYLLABUS_HTML, { headers: { "content-type": "text/html" } });
      }) as typeof fetch,
      // Every source reads as the same HTML here, PDFs included.
      pdfToText: async () => SYLLABUS_HTML.replace(/<[^>]+>/g, " "),
      log: () => undefined,
      now: () => 1_000,
      ...overrides,
    };
    return { d, calls, fetches: () => fetches };
  }

  it("a session never waits on a board's site: cache-only on a miss is unavailable, with no download", async () => {
    const { d, fetches } = deps();
    expect(await getSyllabus("cbse", "class-10", d, "cache-only")).toEqual({ status: "unavailable" });
    expect(fetches()).toBe(0);
  });

  it("reads each subject document once, asks for the requested class, caches, then answers from the cache", async () => {
    const { d, calls, fetches } = deps();
    const first = await getSyllabus("cbse", "class-10", d, "fetch");
    expect(first.status).toBe("ready");
    if (first.status !== "ready") return;
    const n = sourcesFor("cbse", "class-10").length;
    expect(first.syllabus.subjects).toHaveLength(n);
    expect(first.syllabus.subjects[0]!.source.url).toMatch(/^https:\/\/cbseacademic\.nic\.in\//);
    expect(calls).toHaveLength(n);
    expect(JSON.stringify(calls[0]!.content)).toContain("Class: Class 10");

    const downloads = fetches();
    expect(await getSyllabus("cbse", "class-10", d, "cache-only")).toEqual(first);
    expect(await getSyllabus("cbse", "class-10", d, "fetch")).toEqual(first);
    expect(fetches()).toBe(downloads);
  });

  it("a board with no documents on file is unsupported, without a download", async () => {
    const { d, fetches } = deps();
    expect(await getSyllabus("ib", "class-11", d, "fetch")).toEqual({ status: "unsupported" });
    expect(fetches()).toBe(0);
  });

  it("documents that fail to download leave the syllabus unavailable rather than half-invented", async () => {
    const { d } = deps({ fetch: (async () => new Response("nope", { status: 503 })) as typeof fetch });
    expect(await getSyllabus("cisce", "class-10", d, "fetch")).toEqual({ status: "unavailable" });
  });
});
