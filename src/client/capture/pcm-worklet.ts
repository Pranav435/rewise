/**
 * AudioWorklet processor: reads the context's real sample rate (`sampleRate` global), resamples
 * to 16 kHz PCM16 mono and posts one message per CAPTURE_FRAME_MS frame.
 * Built as a separate bundle via `?worker&url` (see capture.ts).
 */
import { CAPTURE_FRAME_MS, CAPTURE_SAMPLE_RATE } from "@shared/config";
import { Resampler } from "./resampler";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new Resampler(sampleRate, CAPTURE_SAMPLE_RATE, CAPTURE_FRAME_MS);

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (const frame of this.resampler.push(channel)) {
        this.port.postMessage({ pcm: frame.pcm.buffer, rms: frame.rms }, [frame.pcm.buffer]);
      }
    }
    return true;
  }
}
registerProcessor("pcm-capture", PcmCaptureProcessor);
