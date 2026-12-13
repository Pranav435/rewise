import { describe, expect, it } from "vitest";
import { BoardSchema } from "@shared/account";
import { LevelSchema } from "@shared/level";
import type { LlmClient, LlmStructuredRequest } from "@shared/llm";
import { createMemoryStore } from "../accounts/store";
import { bundledSyllabus } from "./bundled";
import { createSyllabusReads, FAILED_READ_RETRY_MS, getSyllabus, syllabusKey, type SyllabusDeps } from "./service";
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
      // These tests read the board's documents; the copies shipped with the Worker have their own tests.
      bundled: () => null,
      ...overrides,
    };
    return { d, calls, fetches: () => fetches };
  }

  it("CBSE Class 9 and 10 have a copy shipped with the Worker, read from the board's current documents (C12)", async () => {
    for (const level of ["class-9", "class-10"] as const) {
      const shipped = bundledSyllabus("cbse", level);
      expect(shipped, level).not.toBeNull();
      expect(shipped!.subjects.map((s) => s.source.url).sort()).toEqual(sourcesFor("cbse", level).map((s) => s.url).sort());
      for (const s of shipped!.subjects) expect(s.units.length, s.subject).toBeGreaterThan(0);
    }
    expect(bundledSyllabus("cbse", "class-11")).toBeNull();
  });

  it("without a fresh cached copy, a session and the profile get the shipped copy at once, with no download (C12)", async () => {
    const { d, fetches } = deps({ bundled: bundledSyllabus });
    for (const read of ["cache-only", "fetch", "warm"] as const) {
      const got = await getSyllabus("cbse", "class-9", d, read);
      expect(got.status, read).toBe("ready");
      if (got.status === "ready") expect(got.syllabus.subjects.map((s) => s.subject)).toContain("Science");
    }
    expect(fetches()).toBe(0);
    // A board's own fresh cached read still comes first.
    const cached = { board: "cbse" as const, level: "class-9" as const, subjects: [], fetchedAt: 900 };
    await d.store!.putSyllabus(syllabusKey("cbse", "class-9"), JSON.stringify(cached), 900);
    expect(await getSyllabus("cbse", "class-9", d, "cache-only")).toEqual({ status: "ready", syllabus: cached });
  });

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

  it("sessions warming the cache together share one read; a board that just failed is left alone for a while", async () => {
    const reads = createSyllabusReads();
    let clock = 1_000;
    const { d, calls, fetches } = deps({ reads, now: () => clock });
    const together = await Promise.all([1, 2, 3].map(() => getSyllabus("cbse", "class-10", d, "warm")));
    expect(together.every((r) => r.status === "ready")).toBe(true);
    expect(calls).toHaveLength(sourcesFor("cbse", "class-10").length); // one read, not three

    let downloads = 0;
    const siteDown = (async () => (downloads++, new Response("nope", { status: 503 }))) as typeof fetch;
    const down = deps({ reads, now: () => clock, fetch: siteDown }).d;
    expect(await getSyllabus("cisce", "class-10", down, "warm")).toEqual({ status: "unavailable" });
    const tried = downloads;
    expect(tried).toBeGreaterThan(0);
    expect(await getSyllabus("cisce", "class-10", down, "warm")).toEqual({ status: "unavailable" });
    expect(downloads).toBe(tried); // every session and Talk turn would have read the whole board again
    // A student choosing the board still gets a real try, and so does a session once the wait is over.
    await getSyllabus("cisce", "class-10", down, "fetch");
    expect(downloads).toBe(2 * tried);
    clock += FAILED_READ_RETRY_MS;
    await getSyllabus("cisce", "class-10", down, "warm");
    expect(downloads).toBe(3 * tried);
    expect(fetches()).toBeGreaterThan(0);
  });

  it("a background read that never settles (its request was cut off) is not joined for ever", async () => {
    const reads = createSyllabusReads();
    let clock = 1_000;
    let started = 0;
    const hung = deps({ reads, now: () => clock, fetch: (() => (started++, new Promise<Response>(() => undefined))) as typeof fetch }).d;
    void getSyllabus("cbse", "class-10", hung, "warm");
    void getSyllabus("cbse", "class-10", hung, "warm");
    await Promise.resolve();
    const once = started;
    expect(once).toBeGreaterThan(0);
    expect(started).toBe(once); // joined while young
    clock += 3 * 60 * 1000;
    void getSyllabus("cbse", "class-10", hung, "warm");
    await Promise.resolve();
    expect(started).toBe(2 * once); // too old to be alive: read again
    // A student choosing the board never joins a background read.
    void getSyllabus("cbse", "class-10", hung, "fetch");
    await Promise.resolve();
    expect(started).toBe(3 * once);
  });

  it("documents that fail to download leave the syllabus unavailable rather than half-invented", async () => {
    const { d } = deps({ fetch: (async () => new Response("nope", { status: 503 })) as typeof fetch });
    expect(await getSyllabus("cisce", "class-10", d, "fetch")).toEqual({ status: "unavailable" });
  });
});
