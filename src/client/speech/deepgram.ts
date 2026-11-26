/**
 * DeepgramProvider: streams PCM16 to Deepgram live over a WebSocket opened with a short-lived
 * token minted by our Worker (POST /api/speech/token). The long-lived key never reaches the
 * browser.
 *
 * Browser auth: browsers cannot set an Authorization header on a WebSocket, so the token goes in
 * the Sec-WebSocket-Protocol header: `new WebSocket(url, ["bearer", token])` for /v1/auth/grant
 * JWTs (`["token", apiKey]` is the equivalent for raw API keys). The token only has to be valid
 * when the socket opens; the stream outlives it, so reconnects mint a fresh one.
 *
 * Contract: src/shared/speech.ts. Highlights: frames are buffered while disconnected (newest
 * RECONNECT_BUFFER_MS kept, older reported via onGap) and flushed after reconnect; provider times
 * are mapped onto the session clock through anchors, so a discontinuity in the frames we send
 * (a gap) never shifts later timestamps; stop() never rejects.
 */
import { RECONNECT_BUFFER_MS } from "@shared/config";
import type { Gap } from "@shared/report";
import type { Segment, Word } from "@shared/segment";
import type { SpeechTokenResponse } from "@shared/api";
import type { SpeechConnectionState, SpeechEvents, SpeechProvider, SpeechStartOptions } from "@shared/speech";

export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface DeepgramDeps {
  mintToken(): Promise<SpeechTokenResponse>;
  createSocket?(url: string, protocols: string[]): WebSocketLike;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(h: unknown): void;
  setInterval?(fn: () => void, ms: number): unknown;
  clearInterval?(h: unknown): void;
  now?(): number;
  /** Backoff before reconnect attempt n (0-based). */
  backoffMs?(attempt: number): number;
}

const OPEN = 1;
const KEEPALIVE_AFTER_MS = 8000;
const STOP_WAIT_MS = 5000;

interface Anchor {
  providerMs: number;
  sessionMs: number;
}
interface Chunk {
  text: string;
  words: Word[];
  startMs: number;
  endMs: number;
}
interface BufferedFrame {
  frame: Int16Array;
  atMs: number;
}

const frameMs = (f: Int16Array) => (f.length / 16000) * 1000;

export class DeepgramProvider implements SpeechProvider {
  readonly kind = "deepgram" as const;

  private events: SpeechEvents | null = null;
  private socket: WebSocketLike | null = null;
  private connState: SpeechConnectionState = "closed";
  private stopping = false;
  private stopResolve: (() => void) | null = null;
  private seq = 0;
  private buffer: BufferedFrame[] = [];
  private bufferedMs = 0;
  private dropped: Gap | null = null;
  private anchors: Anchor[] = [];
  private sentMs = 0;
  private chunks: Chunk[] = [];
  private lastSendAt = 0;
  private keepAliveTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private attempt = 0;
  private connecting = false;

  private readonly d: Required<Omit<DeepgramDeps, "createSocket">> & Pick<DeepgramDeps, "createSocket">;

  constructor(deps: DeepgramDeps) {
    this.d = {
      mintToken: deps.mintToken,
      createSocket: deps.createSocket,
      setTimeout: deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimeout: deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      setInterval: deps.setInterval ?? ((fn, ms) => setInterval(fn, ms)),
      clearInterval: deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>)),
      now: deps.now ?? (() => Date.now()),
      backoffMs: deps.backoffMs ?? ((n) => Math.min(8000, 500 * 2 ** n)),
    };
  }

  /** Never rejects: if the first token cannot be minted it buffers, reports and retries with backoff. */
  async start(options: SpeechStartOptions): Promise<void> {
    this.events = options.events;
    this.seq = options.firstSeq ?? 0;
    this.stopping = false;
    this.setState("connecting");
    this.lastSendAt = this.d.now();
    this.keepAliveTimer = this.d.setInterval(() => this.keepAlive(), 1000);
    try {
      this.openSocket(await this.d.mintToken());
    } catch (e) {
      this.events.onError({
        code: "token_failed",
        message: e instanceof Error ? e.message : "Could not get a speech token.",
        recovering: true,
      });
      this.scheduleReconnect();
    }
  }

  pushAudio(frame: Int16Array, atMs: number): void {
    if (this.stopping) return;
    if (this.connState === "open" && this.buffer.length === 0 && this.socket?.readyState === OPEN) {
      this.sendFrame(frame, atMs);
      return;
    }
    this.buffer.push({ frame, atMs });
    this.bufferedMs += frameMs(frame);
    while (this.bufferedMs > RECONNECT_BUFFER_MS && this.buffer.length > 1) {
      const old = this.buffer.shift() as BufferedFrame;
      this.bufferedMs -= frameMs(old.frame);
      const to = Math.round(old.atMs + frameMs(old.frame));
      this.dropped = this.dropped
        ? { fromMs: this.dropped.fromMs, toMs: to }
        : { fromMs: Math.round(old.atMs), toMs: to };
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.clearTimers();
    if (this.connState !== "open" || this.socket?.readyState !== OPEN) {
      // Disconnected at Stop: one reconnect attempt inside the stop window, so buffered audio
      // is flushed and transcribed before we declare it lost.
      await this.reconnectForStop();
    }
    const socket = this.socket;
    this.flushDropped();
    if (this.connState !== "open" || !socket || socket.readyState !== OPEN) {
      // Never reached the provider: the buffered audio is lost, say so plainly.
      if (this.buffer.length > 0) {
        const first = this.buffer[0] as BufferedFrame;
        const last = this.buffer[this.buffer.length - 1] as BufferedFrame;
        this.events?.onGap({ fromMs: Math.round(first.atMs), toMs: Math.round(last.atMs + frameMs(last.frame)) });
      }
      this.buffer = [];
      this.flushUtterance();
      this.closeSocket();
      this.setState("closed");
      return;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.d.clearTimeout(timer);
        this.stopResolve = null;
        resolve();
      };
      this.stopResolve = finish;
      const timer = this.d.setTimeout(finish, STOP_WAIT_MS);
      try {
        socket.send(JSON.stringify({ type: "CloseStream" }));
      } catch {
        finish();
      }
    });
    this.flushUtterance();
    this.closeSocket();
    this.setState("closed");
  }

  // ------------------------------------------------------------------ connection

  private openWaiter: ((opened: boolean) => void) | null = null;

  private reconnectForStop(): Promise<void> {
    return new Promise<void>((resolve) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        this.d.clearTimeout(timer);
        this.openWaiter = null;
        resolve();
      };
      const timer = this.d.setTimeout(finish, STOP_WAIT_MS);
      this.openWaiter = finish;
      if (!this.connecting) void this.reconnect(true);
    });
  }

  private openSocket(token: SpeechTokenResponse): void {
    const make = this.d.createSocket ?? ((url, protocols) => new WebSocket(url, protocols) as unknown as WebSocketLike);
    const socket = make(token.url, ["bearer", token.token.trim()]);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.connecting = true;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.connecting = false;
      this.attempt = 0;
      this.anchors = [];
      this.sentMs = 0;
      this.setState("open");
      this.flushBuffer();
      this.openWaiter?.(true);
    };
    socket.onmessage = (ev) => {
      if (this.socket === socket) this.onMessage(ev.data);
    };
    socket.onerror = () => {
      /* onclose follows; handled there */
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.connecting = false;
      if (this.stopping) {
        this.stopResolve?.();
        this.openWaiter?.(false);
        return;
      }
      this.flushUtterance();
      this.events?.onError({ code: "socket_failed", message: "Speech connection dropped.", recovering: true });
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return;
    this.setState("reconnecting");
    const delay = this.d.backoffMs(this.attempt++);
    this.reconnectTimer = this.d.setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect();
    }, delay);
  }

  private async reconnect(force = false): Promise<void> {
    if ((this.stopping && !force) || this.connecting) return;
    try {
      const token = await this.d.mintToken();
      if (this.stopping && !force) return;
      this.openSocket(token);
    } catch (e) {
      if (this.stopping) {
        this.openWaiter?.(false);
        return;
      }
      this.events?.onError({
        code: "token_failed",
        message: e instanceof Error ? e.message : "Could not get a speech token.",
        recovering: true,
      });
      this.scheduleReconnect();
    }
  }

  private flushBuffer(): void {
    this.flushDropped();
    const pending = this.buffer;
    this.buffer = [];
    this.bufferedMs = 0;
    for (const f of pending) this.sendFrame(f.frame, f.atMs);
  }

  private flushDropped(): void {
    if (this.dropped) {
      this.events?.onGap(this.dropped);
      this.dropped = null;
    }
  }

  private sendFrame(frame: Int16Array, atMs: number): void {
    const last = this.anchors[this.anchors.length - 1];
    const expected = last ? last.sessionMs + (this.sentMs - last.providerMs) : atMs;
    if (!last || Math.abs(atMs - expected) > 20) this.anchors.push({ providerMs: this.sentMs, sessionMs: atMs });
    this.sentMs += frameMs(frame);
    this.lastSendAt = this.d.now();
    try {
      this.socket?.send(frame);
    } catch {
      /* close handler will reconnect */
    }
  }

  private keepAlive(): void {
    if (this.connState === "open" && this.socket?.readyState === OPEN && this.d.now() - this.lastSendAt > KEEPALIVE_AFTER_MS) {
      try {
        this.socket.send(JSON.stringify({ type: "KeepAlive" }));
        this.lastSendAt = this.d.now();
      } catch {
        /* ignore */
      }
    }
  }

  private clearTimers(): void {
    if (this.keepAliveTimer) this.d.clearInterval(this.keepAliveTimer);
    if (this.reconnectTimer) this.d.clearTimeout(this.reconnectTimer);
    this.keepAliveTimer = null;
    this.reconnectTimer = null;
  }

  private closeSocket(): void {
    const s = this.socket;
    this.socket = null;
    try {
      s?.close(1000);
    } catch {
      /* ignore */
    }
  }

  private setState(state: SpeechConnectionState): void {
    if (this.connState === state) return;
    this.connState = state;
    this.events?.onConnectionState(state);
  }

  // ------------------------------------------------------------------ messages

  private toSession(providerSec: number): number {
    const ms = providerSec * 1000;
    let a = this.anchors[0];
    for (const c of this.anchors) if (c.providerMs <= ms + 1) a = c;
    return a ? Math.max(0, Math.round(a.sessionMs + (ms - a.providerMs))) : Math.round(ms);
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === "Results") this.onResults(msg);
    else if (msg.type === "UtteranceEnd") this.flushUtterance();
    else if (msg.type === "Error" || msg.type === "Warning") {
      if (msg.type === "Error") {
        this.events?.onError({
          code: "provider_error",
          message: typeof msg.description === "string" ? msg.description : "Speech provider error.",
          recovering: false,
        });
      }
    }
  }

  private onResults(msg: Record<string, unknown>): void {
    const channel = msg.channel as { alternatives?: Array<{ transcript?: string; words?: RawWord[] }> } | undefined;
    const alt = channel?.alternatives?.[0];
    const transcript = (alt?.transcript ?? "").trim();
    const isFinal = msg.is_final === true;
    if (!isFinal) {
      const pending = this.chunks.map((c) => c.text);
      if (transcript) pending.push(transcript);
      this.events?.onInterim(pending.join(" "));
    } else if (transcript) {
      const start = typeof msg.start === "number" ? msg.start : 0;
      const dur = typeof msg.duration === "number" ? msg.duration : 0;
      const words: Word[] = (alt?.words ?? []).map((w) => {
        const word: Word = {
          text: w.punctuated_word ?? w.word ?? "",
          startMs: this.toSession(w.start ?? start),
          endMs: this.toSession(w.end ?? start + dur),
        };
        if (w.language) word.lang = w.language;
        return word;
      });
      this.chunks.push({
        text: transcript,
        words,
        startMs: words[0]?.startMs ?? this.toSession(start),
        endMs: words[words.length - 1]?.endMs ?? this.toSession(start + dur),
      });
      this.events?.onInterim(this.chunks.map((c) => c.text).join(" "));
    }
    if (isFinal && msg.speech_final === true) this.flushUtterance();
  }

  private flushUtterance(): void {
    if (this.chunks.length === 0) return;
    const chunks = this.chunks;
    this.chunks = [];
    const words = chunks.flatMap((c) => c.words);
    const seq = this.seq++;
    const segment: Segment = {
      id: `s${seq}`,
      seq,
      text: chunks.map((c) => c.text).join(" "),
      startMs: chunks[0]?.startMs ?? 0,
      endMs: chunks[chunks.length - 1]?.endMs ?? 0,
    };
    if (words.length > 0) segment.words = words;
    this.events?.onInterim("");
    this.events?.onSegment(segment);
  }
}

interface RawWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  language?: string;
}
