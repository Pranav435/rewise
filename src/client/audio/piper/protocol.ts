import type { PiperVoice } from "./voices";

/** Messages between the page (client.ts) and the Piper worker (piper.worker.ts). */
export type ToWorker =
  /** Download (once) and load a voice; replaces the loaded one. */
  | { type: "load"; id: number; voice: PiperVoice }
  /** One sentence to WAV, with the loaded voice. */
  | { type: "speak"; id: number; voiceId: string; text: string };

export type FromWorker =
  | { type: "progress"; id: number; loaded: number; total: number }
  | { type: "loaded"; id: number }
  | { type: "audio"; id: number; wav: ArrayBuffer }
  | { type: "error"; id: number; message: string };

/** Cache Storage name for voice models and the speech runtime. Bump to drop every cached voice. */
export const VOICE_CACHE = "rewise-voice-v1";
