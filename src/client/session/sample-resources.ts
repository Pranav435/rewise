/**
 * Canned resources for the bundled sample report, so its resource sheets work offline.
 * The text files are lazy `?raw` chunks (not in the entry chunk) and are precached by the PWA
 * (workbox globs cover assets/*.js).
 */
import type { ResourceRequest } from "@shared/api";

/** Fixture file name for a sample-report request, or null when the API should answer it. */
export function sampleResourceFile(request: ResourceRequest): string | null {
  switch (request.kind) {
    case "exam-answer":
      return request.topic.id === "t1" ? "g01-exam-answer.txt" : null;
    case "gap-fix":
      return request.topic.id === "t1" && (request.keyPointId === "t1-k2" || request.keyPointId === "t1-k3")
        ? `g01-gap-fix-${request.keyPointId}.txt`
        : null;
    case "practice":
      return request.topic.id === "t1" ? "g01-practice-t1.txt" : null;
    case "recap":
      return "g01-recap.txt";
  }
}

/** The sample recap's speech script: its Hinglish with the Hindi in Devanagari, sentence for sentence. */
export const SAMPLE_RECAP_SPEECH_FILE = "g01-recap.speech.txt";

const files = import.meta.glob("../../../fixtures/resources/g01-*.txt", {
  query: "?raw",
  import: "default",
}) as Record<string, () => Promise<string>>;

export async function loadSampleResource(file: string): Promise<string | null> {
  const loader = Object.entries(files).find(([path]) => path.endsWith(`/${file}`))?.[1];
  return loader ? loader() : null;
}
