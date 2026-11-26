/** Test-only helpers for the server package. Not imported by production code. */
import type { AnalyseRequest, ReportEvent } from "@shared/api";
import type { Level } from "@shared/level";
import type { LlmClient, LlmStructuredRequest, LlmTextRequest } from "@shared/llm";
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";

/** Reads a file under the repo root (fixtures/, evals/). Dynamic so it stays outside the tsc project. */
export async function loadJson<T>(repoPath: string): Promise<T> {
  const mod = (await import(/* @vite-ignore */ `../../../${repoPath}`)) as { default: T };
  return mod.default;
}

export async function loadText(repoPath: string): Promise<string> {
  const mod = (await import(/* @vite-ignore */ `../../../${repoPath}?raw`)) as { default: string };
  return mod.default;
}

export interface SegmentFixture {
  fixtureId: string;
  durationMs: number;
  segments: Segment[];
}

export function requestFrom(
  segments: Segment[],
  overrides: Partial<AnalyseRequest> = {},
  level: Level = "class-10",
): AnalyseRequest {
  return { sessionId: "test-session", level, durationMs: 12_200, segments, gaps: [], material: null, ...overrides };
}

/** Builds segments from golden-style lines (id s{i}). */
export function segmentsFromLines(lines: string[]): Segment[] {
  return lines.map((text, seq) => ({ id: `s${seq}`, seq, text, startMs: seq * 2000, endMs: seq * 2000 + 1500 }));
}

export async function collect(events: AsyncIterable<ReportEvent>): Promise<ReportEvent[]> {
  const out: ReportEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

export function doneReport(events: ReportEvent[]): Report {
  const last = events[events.length - 1];
  if (last?.type !== "done") throw new Error(`expected done, got ${last?.type}`);
  return last.report;
}

export interface ScriptedLlm extends LlmClient {
  calls: Array<{ purpose: string; text: string }>;
}

/** An LlmClient whose structured output comes from `script`; output is checked with the request's own schema. */
export function scriptedLlm(
  script: (request: LlmStructuredRequest<unknown>, callNumber: number) => unknown,
  text: (request: LlmTextRequest) => string[] = () => [],
): ScriptedLlm {
  const calls: ScriptedLlm["calls"] = [];
  return {
    kind: "fake",
    calls,
    async structured<T>(request: LlmStructuredRequest<T>) {
      calls.push({ purpose: request.purpose, text: request.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") });
      const output = script(request as LlmStructuredRequest<unknown>, calls.length);
      return request.schema.parse(output);
    },
    async *streamText(request: LlmTextRequest) {
      calls.push({ purpose: request.purpose, text: "" });
      for (const chunk of text(request)) yield chunk;
    },
  };
}
