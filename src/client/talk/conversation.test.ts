import { describe, expect, test, vi } from "vitest";
import type { TutorEvent } from "@shared/api";
import { TALK_IDLE_PAUSE_MS, TALK_MAX_LISTEN_MS, TALK_TURN_MAX_CHARS } from "@shared/config";
import type { TalkListener, TalkListenEvents, TalkTurnRequest } from "@shared/controller";
import type { Report } from "@shared/report";
import type { Segment } from "@shared/segment";
import type { Conversation, TalkTurn } from "@shared/talk";
import { PREFETCH_MS, TURN_END_MS, prefetchDelay } from "../../core/turn-taking";
import { ECHO_TAIL_MS, STUCK_INTERIM_MS, clip, createConversation, type ConversationController } from "./conversation";
import type { SpokenSentence, TutorVoice, TutorVoiceEvents } from "./voice";

const report: Report = {
  sessionId: "s1",
  status: "complete",
  durationMs: 1000,
  gaps: [],
  doubts: [],
  topics: [
    {
      id: "t1",
      title: "Photosynthesis",
      meter: 0.5,
      band: 1,
      keyPoints: [{ id: "k", statement: "Chlorophyll absorbs light.", importance: "core", verdict: "missed", evidence: null, correction: null, source: "general" }],
    },
  ],
};

// ------------------------------------------------------------------ fakes

/** A clock whose timers fire only when the test moves time on. */
function fakeClock(start = 1_000_000) {
  let now = start;
  let timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  return {
    now: () => now,
    after(fn: () => void, ms: number) {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.live && t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        due.live = false;
        due.fn();
      }
      now = until;
      timers = timers.filter((t) => t.live);
    },
  };
}

/** A voice the test plays by hand: a sentence starts when it is its turn, and ends when the test says so. */
function fakeVoice() {
  let events: TutorVoiceEvents | null = null;
  let queue: SpokenSentence[] = [];
  let index = 0;
  let playing = false;
  const v = {
    langs: [] as string[],
    said: [] as string[],
    chimes: 0,
    stops: 0,
    bind(e: TutorVoiceEvents) {
      events = e;
      return () => {
        events = null;
      };
    },
    use(lang: string) {
      v.langs.push(lang);
    },
    say(s: SpokenSentence) {
      queue.push(s);
      if (!playing) start();
    },
    warmed: [] as string[],
    warm(s: SpokenSentence) {
      v.warmed.push(s.text);
    },
    stop() {
      v.stops++;
      queue = [];
      index = 0;
      playing = false;
    },
    busy: () => playing || queue.length > 0,
    chime() {
      v.chimes++;
    },
    status: () => ({ kind: "none" as const }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
    /** The sentence being said ends; the next starts, or the voice drains. */
    finish() {
      queue.shift();
      playing = false;
      if (queue.length) start();
      else events?.onDrain();
    },
    /** Says everything queued. */
    finishAll() {
      while (v.busy()) v.finish();
    },
  };
  function start() {
    playing = true;
    v.said.push(queue[0]!.text);
    events?.onStart(index++);
  }
  return v as typeof v & TutorVoice;
}

/** A tutor stream fed by the test. */
function channel() {
  const items: TutorEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let error: unknown = null;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  return {
    push(...e: TutorEvent[]) {
      items.push(...e);
      poke();
    },
    reply(...texts: string[]) {
      this.push({ type: "voice", lang: "en" }, ...texts.map((t): TutorEvent => ({ type: "sentence", text: t, speech: t })), { type: "done" });
    },
    end() {
      ended = true;
      poke();
    },
    fail(e: unknown) {
      error = e;
      poke();
    },
    async *iterate(signal?: AbortSignal): AsyncGenerator<TutorEvent> {
      for (;;) {
        if (items.length) {
          yield items.shift()!;
          continue;
        }
        if (error) throw error;
        if (ended || signal?.aborted) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    },
  };
}

function setup(options: { initial?: Conversation | null; micFails?: Error } = {}) {
  const clock = fakeClock();
  const voice = fakeVoice();
  const requests: Array<{ request: TalkTurnRequest; turns: TalkTurn[]; signal: AbortSignal; stream: ReturnType<typeof channel> }> = [];
  const saved: Conversation[] = [];
  const listens: Array<{ events: TalkListenEvents; prepared: unknown; listener: TalkListener & { muted: boolean[]; stopped: number } }> = [];
  let id = 0;
  const talk = {
    turn(request: TalkTurnRequest, signal?: AbortSignal) {
      const stream = channel();
      requests.push({ request, turns: [...request.turns], signal: signal!, stream });
      return stream.iterate(signal);
    },
    async save(c: Conversation) {
      saved.push(c);
    },
    listen({ events, prepared }: { events: TalkListenEvents; prepared?: unknown }) {
      const ready = options.micFails ? Promise.reject(options.micFails) : Promise.resolve();
      ready.catch(() => undefined);
      const listener = {
        ready,
        muted: [] as boolean[],
        stopped: 0,
        setMuted(m: boolean) {
          listener.muted.push(m);
          // As the engine does: muting clears what the recogniser held.
          if (m) events.onInterim("");
        },
        getLevel: () => 0.5,
        async stop() {
          listener.stopped++;
        },
      };
      listens.push({ events, prepared, listener });
      return listener;
    },
  };
  const c = createConversation({
    sessionId: "s1",
    report,
    initial: options.initial ?? null,
    talk,
    voice,
    now: clock.now,
    after: clock.after,
    randomId: () => `id${++id}`,
    screenWords: ["Talk it through", "Interrupt", "Mute microphone"],
  });
  const ear = () => listens.at(-1)!.events;
  const segment = (text: string, words?: Segment["words"]): Segment => ({ id: `s${++id}`, seq: id, text, startMs: 0, endMs: 0, ...(words ? { words } : {}) });
  return {
    c,
    clock,
    voice,
    requests,
    saved,
    listens,
    ear,
    /** The student says `text` (an interim, then the final). */
    say(text: string, words?: Segment["words"]) {
      ear().onInterim(text);
      ear().onInterim("");
      ear().onSegment(segment(text, words));
    },
    last: () => requests.at(-1)!,
  };
}

/** Lets the async tutor loop take in everything pushed so far (a macrotask: every pending microtask runs first). */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Opens a new conversation and lets Rewise say its opening `lines` in full. */
async function opened(t: ReturnType<typeof setup>, lines = ["Shall we start with chlorophyll?"]) {
  t.c.start("prepared-audio");
  await flush();
  t.last().stream.reply(...lines);
  await flush();
  t.voice.finishAll();
  await flush();
}

const roles = (c: ConversationController) => c.getSnapshot().turns.map((t) => `${t.role}${t.interrupted ? "*" : ""}: ${t.text}`);
/** An interrupted tutor turn as said / only shown. */
const cut = (t: TalkTurn | undefined) => (t ? { said: t.text.slice(0, t.said ?? t.text.length), shown: t.text.slice(t.said ?? t.text.length).trim() } : null);

// ------------------------------------------------------------------ tests

describe("opening", () => {
  test("Rewise opens a new conversation; the microphone opens with the tap's audio", async () => {
    const t = setup();
    t.c.start("prepared-audio");
    expect(t.listens).toHaveLength(1);
    expect(t.listens[0]!.prepared).toBe("prepared-audio");
    expect(t.c.getSnapshot().phase).toBe("thinking");
    expect(t.requests[0]!.turns).toEqual([]);
    t.last().stream.reply("Chalo, chlorophyll se shuru karein?", "Ya koi doubt?");
    await flush();
    expect(t.voice.langs).toEqual(["en"]);
    expect(t.c.getSnapshot().phase).toBe("speaking");
    expect(t.c.getSnapshot().reply).toEqual({ sentences: ["Chalo, chlorophyll se shuru karein?", "Ya koi doubt?"], current: 0 });
    t.voice.finish();
    expect(t.c.getSnapshot().reply?.current).toBe(1);
    t.voice.finish();
    await flush();
    expect(roles(t.c)).toEqual(["tutor: Chalo, chlorophyll se shuru karein? Ya koi doubt?"]);
    expect(t.c.getSnapshot().phase).toBe("listening");
    expect(t.saved.at(-1)?.turns).toHaveLength(1);
  });

  test("a saved conversation carries on: no new opening; an unanswered question is answered", async () => {
    const turn = (role: "student" | "tutor", text: string, at: number): TalkTurn => ({ id: `t${at}`, role, text, at });
    const base = { sessionId: "s1", owner: "device", startedAt: 1, updatedAt: 2 };
    const done = setup({ initial: { ...base, turns: [turn("tutor", "Hi.", 1)] } });
    done.c.start(null);
    await flush();
    expect(done.requests).toHaveLength(0);
    expect(done.c.getSnapshot().phase).toBe("listening");

    const left = setup({ initial: { ...base, turns: [turn("tutor", "Hi.", 1), turn("student", "Why green?", 2)] } });
    left.c.start(null);
    expect(left.requests).toHaveLength(1);
    expect(left.requests[0]!.turns.map((x) => x.text)).toEqual(["Hi.", "Why green?"]);
  });
});

describe("the student's turn", () => {
  test("ends after a short quiet stretch after a question; Rewise chimes and is asked", async () => {
    const t = setup();
    await opened(t);
    t.ear().onInterim("why is chlorophyll");
    expect(t.c.getSnapshot()).toMatchObject({ phase: "hearing", live: "why is chlorophyll" });
    t.ear().onInterim("");
    t.ear().onSegment({ id: "x", seq: 0, text: "Why is chlorophyll green?", startMs: 0, endMs: 0, words: [{ text: "Why", startMs: 0, endMs: 1, lang: "en" }] });
    // The reply is asked for a moment after they stop, while Rewise still waits to be sure they have finished.
    t.clock.advance(PREFETCH_MS - 1);
    expect(t.requests).toHaveLength(1);
    t.clock.advance(1);
    expect(t.requests).toHaveLength(2);
    const asked = t.requests[1]!.turns.at(-1)!;
    expect(asked).toMatchObject({ role: "student", text: "Why is chlorophyll green?" });
    expect(asked.language?.mix[0]?.lang).toBe("en");
    expect(t.c.getSnapshot()).toMatchObject({ phase: "hearing" });
    expect(t.c.getSnapshot().turns).toHaveLength(1); // not their turn yet
    t.clock.advance(TURN_END_MS.question - PREFETCH_MS);
    expect(t.requests).toHaveLength(2); // the same request becomes the answer
    expect(t.voice.chimes).toBe(1);
    expect(roles(t.c).at(-1)).toBe("student: Why is chlorophyll green?");
    expect(t.c.getSnapshot().phase).toBe("thinking");
  });

  test("waits longer when the last word promises more, and joins what comes next", async () => {
    const t = setup();
    await opened(t);
    t.say("so the chlorophyll is basically");
    t.clock.advance(TURN_END_MS.complete);
    // Asked early, later than usual after a word that promises more, and not yet their turn.
    expect(t.requests).toHaveLength(prefetchDelay(TURN_END_MS.trailing) <= TURN_END_MS.complete ? 2 : 1);
    expect(t.c.getSnapshot().phase).toBe("hearing");
    t.say("the green pigment, right?");
    expect(t.requests.slice(1).every((r) => r.signal.aborted)).toBe(true); // they said more: thrown away
    t.clock.advance(TURN_END_MS.question);
    expect(t.last().turns.at(-1)!.text).toBe("so the chlorophyll is basically the green pigment, right?");
    expect(t.last().signal.aborted).toBe(false);
    expect(t.c.getSnapshot().turns.filter((x) => x.role === "student")).toHaveLength(1);
  });

  test("a reply asked for early is said the moment the turn is over, its first clips made meanwhile; never before", async () => {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(PREFETCH_MS);
    t.last().stream.reply("Because of chlorophyll.", "It reflects green.", "Got it?");
    await flush();
    expect(t.voice.said).toEqual(["Shall we start with chlorophyll?"]);
    expect(t.voice.warmed).toEqual(["Because of chlorophyll.", "It reflects green."]);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "hearing", reply: null });
    t.clock.advance(TURN_END_MS.question - PREFETCH_MS);
    expect(t.voice.said.at(-1)).toBe("Because of chlorophyll.");
    expect(t.voice.chimes).toBe(0); // the answer is ready: no "heard you" first
    expect(t.c.getSnapshot().phase).toBe("speaking");
    t.voice.finishAll();
    await flush();
    expect(roles(t.c).slice(-2)).toEqual(["student: Why is it green?", "tutor: Because of chlorophyll. It reflects green. Got it?"]);
    expect(t.requests).toHaveLength(2);
  });

  test("a student who stops and starts gets at most two replies asked for early in one turn", async () => {
    const t = setup();
    await opened(t);
    for (const part of ["chlorophyll", "absorbs light", "in the leaves", "to make food"]) {
      t.say(part);
      t.clock.advance(PREFETCH_MS + 50);
    }
    expect(t.requests).toHaveLength(3); // the opening and two early, both dropped as they went on
    expect(t.requests.slice(1).every((r) => r.signal.aborted)).toBe(true);
    t.clock.advance(TURN_END_MS.complete);
    expect(t.requests).toHaveLength(4);
    expect(t.last().turns.at(-1)!.text).toBe("chlorophyll absorbs light in the leaves to make food");
    // The next turn may ask early again.
    t.last().stream.reply("Yes.");
    await flush();
    t.voice.finishAll();
    await flush();
    t.say("why green?");
    t.clock.advance(PREFETCH_MS);
    expect(t.requests).toHaveLength(5);
  });

  test("a reply asked for early that fails is asked again when the turn is over, without an error", async () => {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(PREFETCH_MS);
    t.last().stream.fail(new Error("Rewise couldn't answer just now. Try again."));
    await flush();
    expect(t.c.getSnapshot().error).toBeNull();
    t.clock.advance(TURN_END_MS.question);
    expect(t.requests).toHaveLength(3);
    expect(t.last().turns.at(-1)!.text).toBe("Why is it green?");
    expect(t.c.getSnapshot()).toMatchObject({ phase: "thinking", error: null });
  });

  test("an interim that never becomes final still ends the turn", async () => {
    const t = setup();
    await opened(t);
    t.ear().onInterim("what about the roots");
    t.clock.advance(STUCK_INTERIM_MS);
    expect(t.requests[1]!.turns.at(-1)!.text).toBe("what about the roots");
  });

  test("hesitation alone is not a turn, nor the screen's labels read aloud; an affirmation is an answer", async () => {
    const t = setup();
    await opened(t);
    t.say("umm");
    t.clock.advance(TURN_END_MS.short);
    t.say("Interrupt button");
    t.clock.advance(TURN_END_MS.short);
    t.say("Mute microphone, toggle button, not pressed");
    t.clock.advance(TURN_END_MS.short);
    expect(t.requests).toHaveLength(1);
    expect(t.c.getSnapshot().phase).toBe("listening");
    // Rewise offered a choice and waits: "haan" is the answer.
    t.say("haan");
    t.clock.advance(TURN_END_MS.short);
    expect(t.requests).toHaveLength(2);
    expect(t.last().turns.at(-1)?.text).toBe("haan");
  });

  test("bare answers like yes, okay and sure each get a reply", async () => {
    for (const answer of ["yes", "okay", "sure", "haan ji"]) {
      const t = setup();
      await opened(t);
      t.say(answer);
      t.clock.advance(TURN_END_MS.short);
      expect(t.requests, answer).toHaveLength(2);
    }
  });

  test("speaking again while Rewise is still thinking takes the turn back and asks once, with all of it", async () => {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(TURN_END_MS.question);
    expect(t.requests).toHaveLength(2);
    t.say("and why not red");
    expect(t.requests[1]!.signal.aborted).toBe(true);
    t.clock.advance(TURN_END_MS.complete);
    expect(t.requests).toHaveLength(3);
    expect(t.requests[2]!.turns.filter((x) => x.role === "student").map((x) => x.text)).toEqual(["Why is it green? and why not red"]);
    expect(t.c.getSnapshot().turns.filter((x) => x.role === "student").map((x) => x.text)).toEqual(["Why is it green? and why not red"]);
  });
});

describe("barge-in", () => {
  async function speaking() {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Chlorophyll reflects green light.", "It absorbs red and blue.", "That's why leaves look green.");
    await flush();
    expect(t.c.getSnapshot().phase).toBe("speaking");
    return t;
  }

  test("Rewise's own voice heard back never stops it", async () => {
    const t = await speaking();
    const stops = t.voice.stops;
    t.ear().onInterim("chlorophyll reflects green light");
    t.ear().onSegment({ id: "e", seq: 0, text: "Chlorophyll reflects green light.", startMs: 0, endMs: 0 });
    expect(t.voice.stops).toBe(stops);
    expect(t.c.getSnapshot().phase).toBe("speaking");
    expect(t.c.getSnapshot().live).toBe("");
  });

  test("the student's own words stop it at once; what it said is kept as cut off, and their question is answered", async () => {
    const t = await speaking();
    t.voice.finish(); // the first sentence is said; the second starts
    const stops = t.voice.stops;
    t.ear().onInterim("absorbs red wait what about stomata");
    expect(t.voice.stops).toBe(stops + 1);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "hearing", live: "wait what about stomata" });
    t.ear().onInterim("");
    t.ear().onSegment({ id: "b", seq: 1, text: "absorbs red. Wait, what about stomata?", startMs: 0, endMs: 0 });
    t.clock.advance(TURN_END_MS.question);
    // The whole reply stays on screen: what was said, and what was not.
    expect(roles(t.c).slice(-2)).toEqual([
      "tutor*: Chlorophyll reflects green light. It absorbs red and blue. That's why leaves look green.",
      "student: Wait, what about stomata?",
    ]);
    expect(cut(t.c.getSnapshot().turns.at(-2))).toEqual({
      said: "Chlorophyll reflects green light. It absorbs red and blue.",
      shown: "That's why leaves look green.",
    });
    expect(t.requests.at(-2)!.signal.aborted).toBe(true);
    // Asked early, with the cut-off reply before their words, as they are kept.
    expect(t.last().turns.slice(-2).map((x) => [x.role, x.text, x.said])).toEqual([
      ["tutor", "Chlorophyll reflects green light. It absorbs red and blue. That's why leaves look green.", 58],
      ["student", "Wait, what about stomata?", undefined],
    ]);
  });

  test("a stop word on its own stops it", async () => {
    const t = await speaking();
    const stops = t.voice.stops;
    t.ear().onInterim("ruko");
    expect(t.voice.stops).toBe(stops + 1);
  });

  test("a false alarm: nothing real by the end of the turn, and Rewise carries on from the sentence it was saying", async () => {
    const t = await speaking();
    t.voice.finish(); // on to sentence 2
    t.ear().onInterim("what about roots");
    expect(t.c.getSnapshot().phase).toBe("hearing");
    t.ear().onInterim(""); // the words faded without becoming final
    t.clock.advance(TURN_END_MS.complete);
    expect(t.c.getSnapshot().phase).toBe("speaking");
    expect(t.voice.said.slice(-1)).toEqual(["It absorbs red and blue."]);
    t.voice.finishAll();
    await flush();
    expect(roles(t.c).at(-1)).toBe("tutor: Chlorophyll reflects green light. It absorbs red and blue. That's why leaves look green.");
    expect(t.requests).toHaveLength(2); // nothing new was asked
  });

  test("words Rewise is saying itself never count towards cutting in", async () => {
    const t = await speaking();
    const stops = t.voice.stops;
    t.ear().onInterim("but why"); // "why" is in "That's why leaves look green": only one word of theirs
    expect(t.voice.stops).toBe(stops);
  });

  test("after two false alarms it takes more words to cut in", async () => {
    const t = await speaking();
    for (let i = 0; i < 2; i++) {
      const stops = t.voice.stops;
      t.ear().onInterim("what about roots");
      expect(t.voice.stops).toBe(stops + 1);
      t.ear().onInterim("");
      t.clock.advance(TURN_END_MS.complete);
      expect(t.c.getSnapshot().phase).toBe("speaking");
    }
    const stops = t.voice.stops;
    t.ear().onInterim("what about roots");
    expect(t.voice.stops).toBe(stops);
    t.ear().onInterim("what about the roots then");
    expect(t.voice.stops).toBe(stops + 1);
  });

  test("a real cut-in after false alarms brings back the usual two words", async () => {
    const t = await speaking();
    for (let i = 0; i < 2; i++) {
      t.ear().onInterim("what about roots");
      t.ear().onInterim("");
      t.clock.advance(TURN_END_MS.complete);
    }
    t.ear().onInterim("wait"); // a stop word always cuts in
    t.ear().onInterim("");
    t.ear().onSegment({ id: "w", seq: 0, text: "Wait, what about the roots then?", startMs: 0, endMs: 0 });
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Roots take in water.", "They do not make food.");
    await flush();
    const stops = t.voice.stops;
    t.ear().onInterim("what about");
    expect(t.voice.stops).toBe(stops + 1);
  });

  test("listening noises said over Rewise, even as a whole turn, let it carry on", async () => {
    const t = await speaking();
    t.ear().onInterim("wait");
    t.ear().onInterim("");
    t.ear().onSegment({ id: "h", seq: 0, text: "haan okay", startMs: 0, endMs: 0 });
    t.clock.advance(TURN_END_MS.short);
    expect(t.c.getSnapshot().phase).toBe("speaking");
    expect(t.requests).toHaveLength(2);
  });

  test("Interrupt stops Rewise and keeps its whole reply on screen; the echo of its last words is still ignored", async () => {
    const t = await speaking();
    t.c.interrupt();
    expect(cut(t.c.getSnapshot().turns.at(-1))).toEqual({
      said: "Chlorophyll reflects green light.",
      shown: "It absorbs red and blue. That's why leaves look green.",
    });
    expect(t.c.getSnapshot().phase).toBe("listening");
    t.ear().onSegment({ id: "e", seq: 0, text: "reflects green light", startMs: 0, endMs: 0 });
    t.clock.advance(TURN_END_MS.complete);
    expect(t.requests).toHaveLength(2); // nothing new to answer
    // Once the echo can no longer come back, the same words are the student's.
    t.clock.advance(ECHO_TAIL_MS);
    t.say("reflects green light, but why?");
    t.clock.advance(TURN_END_MS.question);
    expect(t.requests).toHaveLength(3);
  });
});

describe("playing a message again (owner, 2026-12-13)", () => {
  const tutorTurns = (c: ConversationController) => c.getSnapshot().turns.filter((x) => x.role === "tutor");

  test("a reply keeps how it was spoken; played again it is said whole, adds no turn, and Rewise listens after", async () => {
    const t = setup();
    await opened(t, ["Shall we start?", "Chlorophyll first."]);
    const opening = t.c.getSnapshot().turns[0]!;
    expect(opening.spoken).toEqual({
      lang: "en",
      sentences: [
        { text: "Shall we start?", speech: "Shall we start?" },
        { text: "Chlorophyll first.", speech: "Chlorophyll first." },
      ],
    });
    expect(t.saved.at(-1)!.turns[0]!.spoken?.lang).toBe("en");

    const said = t.voice.said.length;
    const stops = t.voice.stops;
    t.c.replay(opening.id);
    expect(t.voice.stops).toBe(stops + 1);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "speaking", replaying: opening.id, reply: null });
    expect(t.voice.langs.at(-1)).toBe("en");
    t.voice.finishAll();
    await flush();
    expect(t.voice.said.slice(said)).toEqual(["Shall we start?", "Chlorophyll first."]);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", replaying: null });
    expect(t.c.getSnapshot().turns).toHaveLength(1);
    expect(t.requests).toHaveLength(1);
  });

  test("a reply the student cut off plays again whole, not only the part said before they cut in", async () => {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Chlorophyll reflects green light.", "It absorbs red and blue.", "That's why leaves look green.");
    await flush();
    t.c.interrupt();
    const stopped = tutorTurns(t.c).at(-1)!;
    expect(cut(stopped)).toEqual({ said: "Chlorophyll reflects green light.", shown: "It absorbs red and blue. That's why leaves look green." });
    expect(stopped.spoken?.sentences).toHaveLength(3);
    const turns = t.c.getSnapshot().turns.length;
    const said = t.voice.said.length;
    t.c.replay(stopped.id);
    t.voice.finishAll();
    await flush();
    expect(t.voice.said.slice(said)).toEqual(["Chlorophyll reflects green light.", "It absorbs red and blue.", "That's why leaves look green."]);
    expect(t.c.getSnapshot().turns).toHaveLength(turns);
  });

  test("cutting in stops a replay (no turn is kept for it) and the student's question is answered", async () => {
    const t = setup();
    await opened(t, ["Shall we start?", "Chlorophyll first.", "Then stomata."]);
    t.c.replay(t.c.getSnapshot().turns[0]!.id);
    const stops = t.voice.stops;
    t.ear().onInterim("wait what about roots");
    expect(t.voice.stops).toBe(stops + 1);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "hearing", replaying: null });
    t.ear().onInterim("");
    t.ear().onSegment({ id: "r", seq: 0, text: "Wait, what about roots?", startMs: 0, endMs: 0 });
    t.clock.advance(TURN_END_MS.question);
    expect(roles(t.c)).toEqual(["tutor: Shall we start? Chlorophyll first. Then stomata.", "student: Wait, what about roots?"]);
    expect(t.requests).toHaveLength(2);
  });

  test("a false alarm during a replay lets it carry on from the sentence it was saying", async () => {
    const t = setup();
    await opened(t, ["Shall we start?", "Chlorophyll first.", "Then stomata."]);
    t.c.replay(t.c.getSnapshot().turns[0]!.id);
    t.voice.finish(); // on to sentence 2
    t.ear().onInterim("what about roots");
    t.ear().onInterim("");
    t.clock.advance(TURN_END_MS.complete);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "speaking", replaying: t.c.getSnapshot().turns[0]!.id });
    expect(t.voice.said.at(-1)).toBe("Chlorophyll first.");
    t.voice.finishAll();
    await flush();
    expect(t.c.getSnapshot().turns).toHaveLength(1);
  });

  test("playing one message while Rewise answers keeps the answer as cut off; Interrupt stops a replay; not while thinking", async () => {
    const t = setup();
    await opened(t);
    const first = t.c.getSnapshot().turns[0]!.id;
    t.say("Why is it green?");
    t.clock.advance(TURN_END_MS.question);
    // Thinking: the question must still be answered, so a replay waits.
    const stops = t.voice.stops;
    t.c.replay(first);
    expect(t.voice.stops).toBe(stops);
    expect(t.c.getSnapshot().phase).toBe("thinking");
    t.last().stream.reply("Chlorophyll reflects green light.", "It absorbs red and blue.");
    await flush();
    t.c.replay(first);
    expect(roles(t.c).at(-1)).toBe("tutor*: Chlorophyll reflects green light. It absorbs red and blue.");
    expect(t.c.getSnapshot().replaying).toBe(first);
    t.c.interrupt();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", replaying: null });
    expect(roles(t.c).at(-1)).toBe("tutor*: Chlorophyll reflects green light. It absorbs red and blue.");
  });

  test("a turn saved before replays existed is read from its text, in the conversation's latest voice", async () => {
    const initial: Conversation = {
      sessionId: "s1",
      owner: "device",
      startedAt: 1,
      updatedAt: 3,
      turns: [
        { id: "a", role: "tutor", text: "Old line one. Old line two?", at: 1 },
        { id: "b", role: "student", text: "haan", at: 2 },
        { id: "c", role: "tutor", text: "Chalo shuru karein.", at: 3, spoken: { lang: "hi", sentences: [{ text: "Chalo shuru karein.", speech: "चलो शुरू करें।" }] } },
      ],
    };
    const t = setup({ initial });
    t.c.start("prepared-audio");
    await flush();
    t.c.replay("a");
    expect(t.voice.langs.at(-1)).toBe("hi");
    t.voice.finishAll();
    await flush();
    expect(t.voice.said.slice(-2)).toEqual(["Old line one.", "Old line two?"]);
    t.c.replay("c");
    expect(t.voice.said.at(-1)).toBe("Chalo shuru karein.");
    // A student's turn is not played.
    t.voice.finishAll();
    await flush();
    const n = t.voice.said.length;
    t.c.replay("b");
    expect(t.voice.said).toHaveLength(n);
  });
});

describe("typing, muting and failures", () => {
  test("a typed turn cuts Rewise off and is sent at once", async () => {
    const t = setup();
    await opened(t);
    t.say("why green?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Because of chlorophyll.", "It reflects green.");
    await flush();
    t.c.send("  explain   in english please ");
    // Cut off, but the rest of what it wrote stays on screen.
    expect(roles(t.c).slice(-2)).toEqual(["tutor*: Because of chlorophyll. It reflects green.", "student: explain in english please"]);
    expect(cut(t.c.getSnapshot().turns.at(-2))).toEqual({ said: "Because of chlorophyll.", shown: "It reflects green." });
    expect(t.c.getSnapshot().turns.at(-1)?.typed).toBe(true);
    expect(t.last().turns.at(-1)!.text).toBe("explain in english please");
  });

  test("a failed reply says so and Try again asks again; one that broke off after a sentence keeps it", async () => {
    const t = setup();
    t.c.start(null);
    await flush();
    t.last().stream.push({ type: "error", error: { error: "analysis_failed", message: "Rewise couldn't answer just now. Try again.", retryable: true } });
    await flush();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", error: "Rewise couldn't answer just now. Try again." });
    t.c.retry();
    expect(t.requests).toHaveLength(2);
    expect(t.c.getSnapshot().error).toBeNull();
    t.last().stream.push({ type: "voice", lang: "en" }, { type: "sentence", text: "Half an answer.", speech: "Half an answer." });
    await flush();
    t.last().stream.fail(new Error("dropped"));
    await flush();
    t.voice.finishAll();
    await flush();
    expect(roles(t.c)).toEqual(["tutor: Half an answer."]);
    expect(t.c.getSnapshot().error).toBeNull();
  });

  test("a turn sent again after a failed reply is one turn, asked again (C11)", async () => {
    const t = setup();
    await opened(t);
    t.c.send("why is the sky blue?");
    t.last().stream.push({ type: "error", error: { error: "analysis_failed", message: "Rewise couldn't answer just now. Try again.", retryable: true } });
    await flush();
    t.c.send("Why is the sky blue?");
    expect(roles(t.c).filter((r) => r.startsWith("student"))).toEqual(["student: why is the sky blue?"]);
    expect(t.last().turns.filter((x) => x.role === "student")).toHaveLength(1);
  });

  test("a turn over the length limit keeps its end, where the question is (C11)", () => {
    const long = `${"Photosynthesis needs light and water. ".repeat(80)}So why do plants look green?`;
    const kept = clip(long);
    expect(kept.length).toBeLessThanOrEqual(TALK_TURN_MAX_CHARS);
    expect(kept.startsWith("…")).toBe(true);
    expect(kept.endsWith("So why do plants look green?")).toBe(true);
    expect(kept).toMatch(/^…(Photosynthesis|needs|light|and|water\.) /); // from the start of a word
    expect(clip("  short  ")).toBe("short");
  });

  test("a blocked microphone: typing only, and Rewise still answers", async () => {
    const t = setup({ micFails: new Error("Rewise can't use the microphone: it's blocked for this site. You can still type your questions.") });
    t.c.start(null);
    await flush();
    expect(t.c.getSnapshot().micError).toContain("blocked");
    t.last().stream.reply("Hello.");
    await flush();
    t.voice.finishAll();
    await flush();
    t.c.send("why green");
    expect(t.requests).toHaveLength(2);
  });

  test("muting tells the microphone, and what was said so far, final or not, becomes the turn", async () => {
    const t = setup();
    await opened(t);
    t.ear().onSegment({ id: "m", seq: 0, text: "what is", startMs: 0, endMs: 0 });
    t.ear().onInterim("ATP");
    t.c.setMuted(true);
    expect(t.listens[0]!.listener.muted.at(-1)).toBe(true);
    expect(t.requests.at(-1)!.turns.at(-1)!.text).toBe("what is ATP");
    expect(t.c.getSnapshot().muted).toBe(true);
    t.c.setMuted(false);
    expect(t.listens[0]!.listener.muted.at(-1)).toBe(false);
  });
});

describe("pauses and closing", () => {
  test("an interruption while Rewise is still opening: it opens all the same", async () => {
    const t = setup();
    t.c.start(null);
    await flush();
    t.ear().onInterrupted("track-muted");
    expect(t.requests[0]!.signal.aborted).toBe(false);
    t.last().stream.reply("Shall we start?");
    await flush();
    expect(t.voice.said).toEqual(["Shall we start?"]);
    t.voice.finishAll();
    await flush();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "interrupted" });
    t.ear().onRecovered();
    expect(t.requests).toHaveLength(1);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", pausedFor: null });
  });

  test("a lost recogniser connection shows while it lasts, and a pause clears it", async () => {
    const t = setup();
    await opened(t);
    expect(t.c.getSnapshot().connectionLost).toBe(false);
    t.ear().onConnection?.("lost");
    expect(t.c.getSnapshot().connectionLost).toBe(true);
    t.ear().onConnection?.("ok");
    expect(t.c.getSnapshot().connectionLost).toBe(false);
    t.ear().onConnection?.("lost");
    t.clock.advance(TALK_IDLE_PAUSE_MS);
    expect(t.c.getSnapshot()).toMatchObject({ pausedFor: "idle", connectionLost: false });
  });

  test("a question taken back to be added to is never lost: a pause keeps it and asks it when listening comes back", async () => {
    const t = setup();
    await opened(t);
    t.say("Why is it green?");
    t.clock.advance(TURN_END_MS.question);
    t.say("and why not red"); // while Rewise thinks: the question comes back to be joined
    t.ear().onInterrupted("page-hidden");
    expect(roles(t.c).at(-1)).toBe("student: Why is it green? and why not red");
    t.ear().onRecovered();
    expect(t.last().turns.at(-1)?.text).toBe("Why is it green? and why not red");
  });

  test("closing mid-sentence keeps what the student had said, to be answered next time", async () => {
    const t = setup();
    await opened(t);
    t.ear().onSegment({ id: "c", seq: 0, text: "one more doubt about", startMs: 0, endMs: 0 });
    await t.c.close();
    expect(t.saved.at(-1)!.turns.at(-1)).toMatchObject({ role: "student", text: "one more doubt about" });
  });

  test("a microphone that will not open is let go (its speech stream and wake lock with it)", async () => {
    const t = setup({ micFails: new Error("blocked") });
    t.c.start(null);
    await flush();
    expect(t.listens[0]!.listener.stopped).toBe(1);
  });

  test("two quiet minutes pause listening (the microphone closes); Resume opens it again inside the tap", async () => {
    const t = setup();
    await opened(t);
    t.clock.advance(TALK_IDLE_PAUSE_MS);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "idle" });
    expect(t.listens[0]!.listener.stopped).toBe(1);
    t.say("hello?");
    t.clock.advance(TURN_END_MS.short);
    expect(t.requests).toHaveLength(1);
    const prepare = vi.fn(() => "new-audio");
    t.c.resume(prepare);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(t.listens).toHaveLength(2);
    expect(t.listens[1]!.prepared).toBe("new-audio");
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", pausedFor: null });
  });

  test("a typed turn while paused is answered, and listening stays paused", async () => {
    const t = setup();
    await opened(t);
    t.clock.advance(TALK_IDLE_PAUSE_MS);
    t.c.send("one more thing");
    t.last().stream.reply("Sure.");
    await flush();
    t.voice.finishAll();
    await flush();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "idle" });
  });

  test("after the listening limit, it pauses when Rewise next waits for the student", async () => {
    const t = setup();
    await opened(t);
    for (let i = 0; i < 20; i++) {
      t.say(`question number ${i}?`);
      t.clock.advance(TURN_END_MS.question);
      t.last().stream.reply("Answer.");
      await flush();
      t.voice.finishAll();
      await flush();
      t.clock.advance(TALK_MAX_LISTEN_MS / 20);
    }
    t.say("last one?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Done.");
    await flush();
    t.voice.finishAll();
    await flush();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "limit" });
  });

  test("an interruption (the phone takes the microphone) never stops Rewise: it says the whole reply, then waits", async () => {
    const t = setup();
    await opened(t);
    t.say("why green?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Because of chlorophyll.", "More.");
    await flush();
    const stops = t.voice.stops;
    t.ear().onInterrupted("track-muted");
    expect(t.voice.stops).toBe(stops);
    expect(t.c.getSnapshot()).toMatchObject({ phase: "speaking", pausedFor: "interrupted" });
    // Nothing heard counts while the microphone is away.
    t.ear().onSegment({ id: "z", seq: 9, text: "stop stop", startMs: 0, endMs: 0 });
    expect(t.c.getSnapshot().phase).toBe("speaking");
    t.voice.finishAll();
    await flush();
    expect(roles(t.c).at(-1)).toBe("tutor: Because of chlorophyll. More.");
    expect(t.c.getSnapshot()).toMatchObject({ phase: "paused", pausedFor: "interrupted" });
    expect(t.listens[0]!.listener.stopped).toBe(0);
    t.ear().onRecovered();
    expect(t.c.getSnapshot()).toMatchObject({ phase: "listening", pausedFor: null });
  });

  test("an interruption while Rewise thinks lets it finish thinking and answer", async () => {
    const t = setup();
    await opened(t);
    t.say("why green?");
    t.clock.advance(TURN_END_MS.question);
    t.ear().onInterrupted("audio-context-interrupted");
    expect(t.last().signal.aborted).toBe(false);
    t.last().stream.reply("Because of chlorophyll.");
    await flush();
    expect(t.voice.said.at(-1)).toBe("Because of chlorophyll.");
  });

  test("an interruption while the student is talking: what they said is their turn, and it is answered", async () => {
    const t = setup();
    await opened(t);
    t.say("why is the leaf");
    t.ear().onInterim("green and not");
    t.ear().onInterrupted("track-muted");
    expect(roles(t.c).at(-1)).toBe("student: why is the leaf green and not");
    expect(t.c.getSnapshot().phase).toBe("thinking");
    expect(t.last().turns.at(-1)!.text).toBe("why is the leaf green and not");
  });

  test("closing keeps what Rewise had said, stops the microphone, saves, and ignores anything after", async () => {
    const t = setup();
    await opened(t);
    t.say("why green?");
    t.clock.advance(TURN_END_MS.question);
    t.last().stream.reply("Because of chlorophyll.", "More.");
    await flush();
    await t.c.close();
    expect(t.c.getSnapshot().phase).toBe("closed");
    expect(t.listens[0]!.listener.stopped).toBe(1);
    expect(t.saved.at(-1)!.turns.at(-1)).toMatchObject({ text: "Because of chlorophyll. More.", interrupted: true, said: 23 });
    t.say("are you there?");
    t.clock.advance(TURN_END_MS.question);
    expect(t.c.getSnapshot().turns.at(-1)?.text).toBe("Because of chlorophyll. More.");
  });

  test("turn times always increase, even within one millisecond", async () => {
    const t = setup();
    await opened(t);
    t.c.send("a");
    t.c.send("b");
    const times = t.c.getSnapshot().turns.map((x) => x.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(times).size).toBe(times.length);
  });
});
