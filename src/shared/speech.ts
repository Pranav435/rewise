/**
 * SpeechProvider: streaming transcription seam. Owned by the orchestrator.
 * Adapters: DeepgramProvider (real, src/client/speech/deepgram.ts) and FakeSpeechProvider
 * (replays fixture segments on a timer, src/client/speech/fake.ts).
 *
 * Contract every adapter honours:
 * - Audio in: PCM16 mono at CAPTURE_SAMPLE_RATE, one frame per CAPTURE_FRAME_MS, stamped with
 *   the session clock (ms since session start, from the audio sample count, not Date.now()).
 * - Segments out: finalised transcript only, with session-clock timestamps, seq increasing by 1.
 *   Interim text is reported separately and is never persisted.
 * - Connection drops: the adapter buffers frames while disconnected, reconnects (fresh token),
 *   and flushes the buffer so no speech is lost for drops ≤ RECONNECT_BUFFER_MS. For longer drops
 *   it keeps only the newest RECONNECT_BUFFER_MS of audio and reports the lost stretch via onGap.
 * - stop(): sends end-of-stream, waits (≤ 5 s) for the remaining final segments, then resolves.
 *   It never rejects; failures are reported through onError and stop still resolves.
 * - The adapter never plays sound and never touches the DOM.
 */
import type { Segment } from "./segment";
import type { Gap } from "./report";
import { SPOKEN_LANGS } from "./language";

export type SpeechConnectionState = "connecting" | "open" | "reconnecting" | "closed";

export interface SpeechError {
  code: "token_failed" | "socket_failed" | "provider_error" | "unsupported";
  message: string;
  /** True if the adapter will keep retrying on its own. */
  recovering: boolean;
}

export interface SpeechEvents {
  onSegment(segment: Segment): void;
  /** Latest non-final text (for the Peek toggle only). Empty string clears it. */
  onInterim(text: string): void;
  onConnectionState(state: SpeechConnectionState): void;
  onGap(gap: Gap): void;
  onError(error: SpeechError): void;
}

export interface SpeechStartOptions {
  sessionId: string;
  events: SpeechEvents;
  /** Resume an orphaned or reconnected session: first seq and session-clock offset to use. */
  firstSeq?: number;
  clockOffsetMs?: number;
}

export interface SpeechProvider {
  readonly kind: "deepgram" | "fake";
  start(options: SpeechStartOptions): Promise<void>;
  /** PCM16 mono 16 kHz; `atMs` = session-clock time of the frame's first sample. */
  pushAudio(frame: Int16Array, atMs: number): void;
  stop(): Promise<void>;
}

/** Deepgram live query parameters (decision 14). Built server-side into SpeechTokenResponse.url. */
export const DEEPGRAM_LIVE_PARAMS = {
  model: "nova-3",
  language: "multi",
  encoding: "linear16",
  sample_rate: "16000",
  channels: "1",
  punctuate: "true",
  smart_format: "true",
  interim_results: "true",
  /** Deepgram recommends 100 ms endpointing for code-switching. */
  endpointing: "100",
  utterance_end_ms: "1000",
  vad_events: "true",
} as const;

/**
 * `language_hint`, one per language (2026-11-29): biases nova-3 multi's detection toward English and the Indian
 * languages Rewise supports, out of the 55 it knows. Deepgram's advice for code-switching: "hint every language you
 * expect, or send no hints". Hints do not restrict what it transcribes. A code missing from Deepgram's multilingual
 * table rejects the stream with HTTP 400, so only codes from it go here.
 */
export const DEEPGRAM_LANGUAGE_HINTS: readonly string[] = SPOKEN_LANGS;

/**
 * The live WebSocket URL with every query parameter (hints repeated, so not a plain object). `language` and `hints`
 * come from the student's speaking language (src/shared/account.ts DEEPGRAM_LISTEN); the hints go only with the
 * code-switching model ("multi"), since a single-language model has nothing to choose between. Without hints of its
 * own, "multi" expects every language Rewise supports.
 */
export function deepgramLiveUrl(
  language: string = DEEPGRAM_LIVE_PARAMS.language,
  hints: readonly string[] = DEEPGRAM_LANGUAGE_HINTS,
): string {
  const params = new URLSearchParams({ ...DEEPGRAM_LIVE_PARAMS, language });
  if (language === "multi") for (const lang of hints) params.append("language_hint", lang);
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}
