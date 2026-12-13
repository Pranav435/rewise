/**
 * How Rewise asks for the microphone and cleans up what it hears. Sessions, the microphone prompt before Start, and
 * the sound check all go through here, so the check hears exactly what a session hears (owner, 2026-12-13: the check
 * said "too noisy" for rooms a session copes with, because it listened to the raw microphone).
 *
 *  1. The browser's own processing: noise suppression (fans, traffic, hiss), echo cancellation (Rewise's own voice
 *     from the speaker) and automatic gain (a soft or distant voice is brought up).
 *  2. Rewise's own: a steep high-pass filter under the voice's range, for what noise suppression leaves: mains hum,
 *     rumble from a fan or traffic, wind, and the thump of a phone being moved on a desk. Speech recognition gets
 *     nothing useful from below it.
 *
 * Only the sound check's speaker test asks for the raw microphone: echo cancellation would take out the very hisses
 * it plays through the speaker to listen for.
 */

/** What every session (and the sound check's voice and room recordings) asks for. */
export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

/** The speaker test only: the room and the speaker as they are. */
export const RAW_MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
};

/**
 * The high-pass filter's corner. Fourth order (two Butterworth sections, 24 dB an octave): 50 Hz hum comes down by
 * about 16 dB and 60 Hz by about 10, while 100 Hz, about as low as a deep voice goes, loses well under 1 dB.
 */
export const VOICE_HIGHPASS_HZ = 80;
/** The two sections' Q for a fourth-order Butterworth response. */
const BUTTERWORTH_Q = [0.5412, 1.3066] as const;

/**
 * The microphone's way into the capture graph: `source` through the high-pass filter. Returns the node to connect
 * onward, and a disconnect for teardown.
 */
export function cleanVoice(ctx: BaseAudioContext, source: AudioNode): { output: AudioNode; disconnect: () => void } {
  const sections = BUTTERWORTH_Q.map((q) => {
    const f = ctx.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = VOICE_HIGHPASS_HZ;
    f.Q.value = q;
    return f;
  });
  let at: AudioNode = source;
  for (const f of sections) {
    at.connect(f);
    at = f;
  }
  return {
    output: at,
    disconnect: () => {
      for (const f of sections) {
        try {
          f.disconnect();
        } catch {
          /* already disconnected */
        }
      }
    },
  };
}

/** What the browser actually turned on (it may ignore a request): shown in the sound check's measurements. */
export interface MicProcessing {
  noiseSuppression: boolean | null;
  echoCancellation: boolean | null;
  autoGainControl: boolean | null;
  /** The microphone's own rate, before the 16 kHz resampling. */
  sampleRate: number | null;
  /** The microphone's name, when the browser gives it. */
  label: string | null;
}

export function processingOf(stream: MediaStream): MicProcessing {
  const track = stream.getAudioTracks()[0];
  const s = (track?.getSettings?.() ?? {}) as MediaTrackSettings;
  const flag = (v: unknown) => (typeof v === "boolean" ? v : null);
  return {
    noiseSuppression: flag(s.noiseSuppression),
    echoCancellation: flag(s.echoCancellation),
    autoGainControl: flag(s.autoGainControl),
    sampleRate: typeof s.sampleRate === "number" ? s.sampleRate : null,
    label: track?.label || null,
  };
}
