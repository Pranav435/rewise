import { describe, expect, it } from "vitest";
import type { MaterialDigest } from "@shared/material";
import { digestMaterial, analyseSession, streamResourceText } from "../analysis/pipeline";
import { collect, doneReport, loadJson, loadText, requestFrom, segmentsFromLines } from "../analysis/test-helpers";
import { FIXTURE1_EXAM_ANSWER, FIXTURE1_TEXT, createFakeLlm } from "./fake";

const llm = createFakeLlm({ delayMs: 0 });
const deps = { llm };

describe("fake LLM", () => {
  it("embedded fixture 1 data matches the fixture files", async () => {
    const seg = await loadJson<{ segments: Array<{ text: string }> }>("fixtures/segments/g01-photosynthesis.json");
    expect(seg.segments.map((s) => s.text).join(" ")).toBe(FIXTURE1_TEXT);
    expect(FIXTURE1_EXAM_ANSWER).toBe(await loadText("fixtures/resources/g01-exam-answer.txt"));
  });

  it("makes an honest demo for any other transcript", async () => {
    const lines = [
      "Newton ka first law kehta hai ki object apni state mein rehta hai jab tak force na lage.",
      "Doubt: inertia ka matlab kya hota hai exactly?",
      "Mass jitna zyada hoga inertia utni zyada hoti hai yaar.",
    ];
    const events = await collect(analyseSession(requestFrom(segmentsFromLines(lines)), deps));
    const report = doneReport(events);
    expect(report.status).toBe("complete");
    expect(report.topics[0]!.title).toBe("Your session (demo)");
    const kps = report.topics[0]!.keyPoints;
    expect(kps.length).toBeGreaterThanOrEqual(1);
    expect(kps.length).toBeLessThanOrEqual(4);
    for (const kp of kps) {
      expect(kp).toMatchObject({ verdict: "solid", statement: "Demo mode: simulated key point" });
    }
    expect(kps[0]!.evidence).toBe("Newton ka first law kehta hai");
    expect(report.doubts).toHaveLength(1);
    expect(report.doubts[0]!.answer).toBe("Demo mode: connect Workers AI to get a real answer.");
  });

  it("digests the elodea material from the g11 golden and anything else generically", async () => {
    const golden = await loadJson<{ material: MaterialDigest }>("evals/golden/g11-elodea-material.json");
    const elodea = await digestMaterial(
      { bytes: new TextEncoder().encode("%PDF-1.4 /Type /Page"), mediaType: "application/pdf", fileName: "Elodea-notes.pdf" },
      "class-9",
      deps,
    );
    expect(elodea.facts.map((f) => f.text)).toEqual(golden.material.facts.map((f) => f.text));
    expect(elodea.facts[0]!.id).toBe("f1");
    expect(elodea).toMatchObject({ kind: "pdf", pages: 1, fileName: "Elodea-notes.pdf" });
    expect(elodea.id).toMatch(/^m-/);

    const other = await digestMaterial(
      { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png", fileName: "page.png" },
      "class-9",
      deps,
    );
    expect(other.facts).toHaveLength(1);
    expect(other.pages).toBeNull();
  });

  it("streams the fixture exam answer progressively, other resources as demo text", async () => {
    const fixture = await loadJson<{ segments: unknown[] }>("fixtures/segments/g01-photosynthesis.json");
    expect(fixture.segments).toHaveLength(2);
    const report = await loadJson<import("@shared/report").Report>("fixtures/reports/g01-photosynthesis.report.json");
    const chunks: string[] = [];
    for await (const c of streamResourceText(
      { kind: "exam-answer", topic: report.topics[0]!, level: "class-10", transcript: FIXTURE1_TEXT, material: null },
      deps,
    )) {
      chunks.push(c);
    }
    // the exam-answer word guard re-chunks at sentence boundaries, so only progressiveness is asserted
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.join("")).toBe(FIXTURE1_EXAM_ANSWER);

    const demo = await collect2(
      streamResourceText({ kind: "recap", report, level: "class-10", transcript: "", material: null }, deps),
    );
    expect(demo).toMatch(/^Demo mode/);
  });
});

async function collect2(it: AsyncIterable<string>): Promise<string> {
  let s = "";
  for await (const c of it) s += c;
  return s;
}
