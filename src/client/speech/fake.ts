/**
 * FakeSpeechProvider: replays fixture segments on a timer, ignoring audio. Used whenever the
 * server reports speech "mock" (no Deepgram key), and in e2e tests.
 *
 * Selecting a fixture (URL query):
 *   ?fixture=<id>   a file in fixtures/segments/<id>.json, else evals/golden/<id>.json `lines`
 *                   with the synthetic timing of evals/types.ts. Default: g01-photosynthesis.
 *   ?speech=fast    10x faster timers (e2e). Segment timestamps stay as in the fixture.
 * Fixtures are loaded lazily with import.meta.glob so none of them is in the entry chunk.
 */
import type { Segment } from "@shared/segment";
import { SegmentSchema } from "@shared/segment";
import type { SpeechEvents, SpeechProvider, SpeechStartOptions } from "@shared/speech";

export const DEFAULT_FIXTURE_ID = "g01-photosynthesis";
export const FAST_SPEED = 10;

const segmentFiles = import.meta.glob("../../../fixtures/segments/*.json", { import: "default" }) as Record<
  string,
  () => Promise<unknown>
>;
const goldenFiles = import.meta.glob("../../../evals/golden/*.json", { import: "default" }) as Record<
  string,
  () => Promise<unknown>
>;

const byId = (files: Record<string, () => Promise<unknown>>, id: string) =>
  Object.entries(files).find(([path]) => path.endsWith(`/${id}.json`))?.[1];

/** Synthetic timing from evals/types.ts: 400 ms per word, 300 ms pause, first segment at 500 ms. */
export function linesToSegments(lines: readonly string[]): Segment[] {
  let t = 500;
  return lines.map((text, i) => {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const startMs = t;
    const endMs = startMs + words * 400;
    t = endMs + 300;
    return { id: `s${i}`, seq: i, text, startMs, endMs };
  });
}

export async function loadFixtureSegments(fixtureId: string = DEFAULT_FIXTURE_ID): Promise<Segment[]> {
  const seg = byId(segmentFiles, fixtureId);
  if (seg) {
    const raw = (await seg()) as { segments: unknown };
    return SegmentSchema.array().parse(raw.segments);
  }
  const golden = byId(goldenFiles, fixtureId);
  if (golden) {
    const raw = (await golden()) as { lines: string[] };
    return linesToSegments(raw.lines);
  }
  if (fixtureId !== DEFAULT_FIXTURE_ID) return loadFixtureSegments(DEFAULT_FIXTURE_ID);
  throw new Error(`Fixture not found: ${fixtureId}`);
}

export interface FakeSpeechOptions {
  fixtureId?: string;
  speed?: number;
  load?: (fixtureId: string) => Promise<Segment[]>;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/** Reads ?fixture= and ?speech=fast from a query string. */
export function fakeOptionsFromSearch(search: string): FakeSpeechOptions {
  const params = new URLSearchParams(search);
  return {
    fixtureId: params.get("fixture") ?? undefined,
    speed: params.get("speech") === "fast" ? FAST_SPEED : 1,
  };
}

export class FakeSpeechProvider implements SpeechProvider {
  readonly kind = "fake" as const;
  private timers: unknown[] = [];
  private events: SpeechEvents | null = null;
  private stopped = false;
  private readonly speed: number;
  private readonly set: (fn: () => void, ms: number) => unknown;
  private readonly clear: (h: unknown) => void;

  constructor(private readonly options: FakeSpeechOptions = {}) {
    this.speed = Math.max(0.1, options.speed ?? 1);
    this.set = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clear = options.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  async start(start: SpeechStartOptions): Promise<void> {
    this.events = start.events;
    this.stopped = false;
    const load = this.options.load ?? loadFixtureSegments;
    const segments = await load(this.options.fixtureId ?? DEFAULT_FIXTURE_ID);
    if (this.stopped) return;
    start.events.onConnectionState("open");
    const firstSeq = start.firstSeq ?? 0;
    segments.forEach((segment, i) => {
      const seq = firstSeq + i;
      const final = { ...segment, id: `s${seq}`, seq };
      const dueMs = segment.endMs / this.speed;
      // A short interim (first half of the words) shortly before the segment is final.
      const words = segment.text.split(/\s+/);
      const interimAt = Math.max(0, dueMs - Math.min(600, (segment.endMs - segment.startMs) / 2) / this.speed);
      this.timers.push(
        this.set(() => this.events?.onInterim(words.slice(0, Math.max(1, Math.ceil(words.length / 2))).join(" ")), interimAt),
        this.set(() => {
          this.events?.onInterim("");
          this.events?.onSegment(final);
        }, dueMs),
      );
    });
  }

  pushAudio(): void {
    // Audio is ignored: the transcript comes from the fixture.
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) this.clear(t);
    this.timers = [];
    this.events?.onInterim("");
    this.events?.onConnectionState("closed");
  }
}
