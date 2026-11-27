import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext } from "@playwright/test";

export const FAKE_MIC_URL = "/__e2e/fake-mic.wav";
const WAV_PATH = resolve("fixtures/audio/fixture1.wav");

/** Runs inside the page (serialised via toString). `hung` = a previous probe saw the real getUserMedia hang. */
function pageScript(args: { hung: boolean; raceMs: number; url: string }): void {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const real = md.getUserMedia.bind(md);
  const w = window as unknown as { __fakeMicMode?: "browser" | "page" };
  // PCM of the WAV (mono float32), parsed without any AudioContext: some macOS setups refuse a second
  // audio output stream in headless Chromium ("error from the audio device"), and <audio> stalls there.
  let pcm: Promise<{ data: Float32Array; rate: number }> | null = null;
  const prepare = () => {
    if (!pcm) {
      pcm = fetch(args.url)
        .then((r) => r.arrayBuffer())
        .then((buf) => {
          const dv = new DataView(buf);
          let pos = 12;
          let rate = 16000;
          let channels = 1;
          let bits = 16;
          let fmt = 1;
          let off = 0;
          let len = 0;
          while (pos + 8 <= buf.byteLength) {
            const id = String.fromCharCode(dv.getUint8(pos), dv.getUint8(pos + 1), dv.getUint8(pos + 2), dv.getUint8(pos + 3));
            const size = dv.getUint32(pos + 4, true);
            if (id === "fmt ") {
              fmt = dv.getUint16(pos + 8, true);
              channels = dv.getUint16(pos + 10, true);
              rate = dv.getUint32(pos + 12, true);
              bits = dv.getUint16(pos + 22, true);
            } else if (id === "data") {
              off = pos + 8;
              len = Math.min(size, buf.byteLength - off);
              break;
            }
            pos += 8 + size + (size % 2);
          }
          const bytes = bits / 8;
          const n = Math.floor(len / (bytes * channels));
          const data = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            const p = off + i * bytes * channels; // first channel only
            data[i] = fmt === 3 ? dv.getFloat32(p, true) : bits === 16 ? dv.getInt16(p, true) / 32768 : bits === 8 ? (dv.getUint8(p) - 128) / 128 : dv.getInt32(p, true) / 2147483648;
          }
          return { data, rate };
        });
      pcm.catch(() => undefined);
    }
    return pcm;
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void prepare());
  else void prepare();

  type Gen = MediaStreamTrack & { writable: WritableStream<unknown> };
  const G = (window as unknown as { MediaStreamTrackGenerator?: new (i: { kind: "audio" }) => Gen }).MediaStreamTrackGenerator;
  const AD = (window as unknown as { AudioData?: new (i: unknown) => unknown }).AudioData;

  async function fake(constraints: MediaStreamConstraints): Promise<MediaStream> {
    if (!G || !AD) throw new DOMException("fake mic unavailable (no MediaStreamTrackGenerator)", "NotFoundError");
    const { data, rate } = await prepare();
    const track = new G({ kind: "audio" });
    const writer = track.writable.getWriter();
    let alive = true;
    const chunk = Math.round(rate / 100); // 10 ms
    void (async () => {
      const t0 = performance.now();
      let sent = 0;
      let pos = 0;
      while (alive) {
        const due = Math.floor(((performance.now() - t0) / 1000) * rate);
        while (alive && sent < due) {
          const out = new Float32Array(chunk);
          for (let i = 0; i < chunk; i++) out[i] = data[pos++ % data.length] as number;
          await writer.write(new AD({ format: "f32-planar", sampleRate: rate, numberOfFrames: chunk, numberOfChannels: 1, timestamp: Math.round((sent / rate) * 1e6), data: out }));
          sent += chunk;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    })().catch(() => undefined);
    const audio = constraints.audio;
    const asked = (typeof audio === "object" && audio ? audio : {}) as MediaTrackConstraints;
    const origStop = track.stop.bind(track);
    track.stop = () => {
      alive = false;
      origStop();
    };
    Object.defineProperty(track, "label", { value: "Rewise e2e fake mic (WAV)", configurable: true });
    const origSettings = track.getSettings.bind(track);
    track.getSettings = () => ({
      ...origSettings(),
      deviceId: "rewise-e2e-fake-mic",
      groupId: "rewise-e2e",
      channelCount: 1,
      sampleRate: rate,
      echoCancellation: Boolean(asked.echoCancellation ?? false),
      noiseSuppression: Boolean(asked.noiseSuppression ?? false),
      autoGainControl: Boolean(asked.autoGainControl ?? false),
    });
    w.__fakeMicMode = "page";
    return new MediaStream([track]);
  }

  md.getUserMedia = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
    if (!constraints || !constraints.audio) return real(constraints);
    if (args.hung) return fake(constraints);
    const attempt = real(constraints);
    attempt.catch(() => undefined);
    const winner = await Promise.race([
      attempt.then((s) => ({ s }), (e: unknown) => ({ e })),
      new Promise<null>((r) => setTimeout(() => r(null), args.raceMs)),
    ]);
    if (winner && "s" in winner) {
      w.__fakeMicMode = "browser";
      return winner.s;
    }
    if (winner && "e" in winner) throw winner.e;
    // Real call hung: if it ever resolves, release it.
    attempt.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
    return fake(constraints);
  };
}

export async function installFakeMic(context: BrowserContext, hung: boolean): Promise<void> {
  await context.route(`**${FAKE_MIC_URL}`, (route) =>
    route.fulfill({ status: 200, contentType: "audio/wav", body: readFileSync(WAV_PATH) }),
  );
  await context.addInitScript(pageScript, { hung, raceMs: 1500, url: FAKE_MIC_URL });
}
