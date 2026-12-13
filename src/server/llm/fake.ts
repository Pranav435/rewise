/**
 * Mock-mode LLM. Deterministic. It answers the SAME structured calls the real pipeline makes, so mock
 * mode exercises the pipeline, evidence check and meter.
 *  - Fixture 1 (fixtures/segments/g01-photosynthesis.json): reproduces fixtures/reports/g01-photosynthesis.report.json.
 *  - Any other transcript: an honest demo, never presented as analysis.
 * Fixture data is embedded (not imported) so this file stays inside the worker and node tsconfig projects;
 * fake.test.ts checks the embedded copies against the fixture files.
 */
import { detectParkedDoubts } from "../../core/doubt";
import { normaliseText } from "../../core/evidence";
import {
  LlmError,
  type LlmClient,
  type LlmContent,
  type LlmStructuredRequest,
  type LlmTextRequest,
} from "@shared/llm";
import type { MaterialDigest } from "@shared/material";
import type { Segment } from "@shared/segment";
import {
  KNOWN_NOTES_HEADING,
  RECAP_RESIZE_PURPOSE,
  SPEECH_LINE_PURPOSE,
  SPEECH_SCRIPT_INPUT_HEADING,
  TUTOR_OPEN_LINE,
  TUTOR_PURPOSE,
  TUTOR_TURNS_HEADING,
  type DoubtsOutput,
  type MaterialOutput,
  type MemoryOutput,
  type OutlineOutput,
  type SpeechScriptOutput,
  type PracticeCheckOutput,
  type TopicOutput,
} from "../analysis/prompts";

export interface FakeLlmOptions {
  /** Fixed delay per pass in ms (0 in tests). Default: 200 to 600 ms depending on the pass. */
  delayMs?: number;
  /** Digest returned for a file whose name contains "elodea" (defaults to the g11 golden material). */
  elodeaDigest?: MaterialDigest;
}

const DEFAULT_DELAYS: Record<string, number> = { outline: 250, topic: 500, doubts: 400, material: 450 };

// ------------------------------------------------------------------ fixture 1 (embedded)

export const FIXTURE1_TEXT =
  "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots. Doubt: stomata kya karte hain?";

const FIXTURE1_OUTLINE: OutlineOutput = {
  topics: [{ id: "t1", title: "Photosynthesis", segmentIds: ["s0"] }],
  doubts: [
    { id: "d1", question: "What do stomata do?", quote: "Doubt: stomata kya karte hain?", topicId: "t1" },
  ],
};

const FIXTURE1_TOPIC: TopicOutput = {
  keyPoints: [
    {
      statement: "Plants make glucose from carbon dioxide and water using energy from sunlight.",
      importance: "core",
      source: "general",
      notesError: null,
      needs: [
        { idea: "Sunlight, carbon dioxide and water go in", said: "stated" },
        { idea: "Glucose is made", said: "stated" },
      ],
      rationale: "Student names sunlight, CO2, water and glucose correctly.",
      verdict: "solid",
      evidence: "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai",
      correction: null,
    },
    {
      statement: "Chlorophyll in the chloroplasts of leaves absorbs the light energy.",
      importance: "core",
      source: "general",
      notesError: null,
      needs: [{ idea: "Chlorophyll absorbs the light", said: "absent" }],
      rationale: "Chlorophyll is never mentioned.",
      verdict: "missed",
      evidence: null,
      correction: null,
    },
    {
      statement: "Oxygen is released as a by-product and leaves the plant through the stomata.",
      importance: "supporting",
      source: "general",
      notesError: null,
      needs: [
        { idea: "Oxygen is released", said: "stated" },
        { idea: "It leaves through the stomata", said: "contradicted" },
      ],
      rationale: "Student says oxygen exits through the roots, which contradicts the reference.",
      verdict: "wrong",
      evidence: "the oxygen goes out through the roots",
      correction: "Oxygen roots se nahi nikalti, wo leaves ke stomata se bahar jaati hai.",
    },
  ],
};

const FIXTURE1_DOUBTS: DoubtsOutput = {
  answers: [
    {
      doubtId: "d1",
      answer:
        "Stomata leaf pe tiny pores hote hain jo gases ko andar aur bahar jaane dete hain: CO2 andar aati hai aur oxygen bahar jaati hai. Inhi se paani vapour bankar bhi nikalta hai, jise transpiration kehte hain.",
    },
  ],
};

export const FIXTURE1_EXAM_ANSWER =
  "Photosynthesis is the process by which green plants make their own food. Plants take in carbon dioxide from the air and water from the soil, and use the energy of sunlight to turn them into glucose.\n\n" +
  "This happens in the chloroplasts of the leaf cells. The green pigment chlorophyll in the chloroplasts absorbs the light energy and converts it into chemical energy, which is stored in glucose.\n\n" +
  "Oxygen is released as a by-product. It leaves the plant through the stomata, the tiny pores on the surface of the leaf, and not through the roots. Carbon dioxide also enters the leaf through the stomata.\n\n" +
  "The overall reaction can be written as:\n\n" +
  "6CO2 + 6H2O → C6H12O6 + 6O2 (in the presence of sunlight and chlorophyll)\n";

const ELODEA_DIGEST: MaterialDigest = {
  id: "m-elodea-notes",
  kind: "pdf",
  fileName: "elodea-lab-notes.pdf",
  title: "Lab 4: Light intensity and photosynthesis in Elodea (class notes)",
  topics: ["Photosynthesis", "Effect of light intensity on photosynthesis"],
  facts: [
    { id: "f1", text: "In Lab 4, an Elodea shoot was placed in a beaker of water in tank B with a 60 W lamp as the light source.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f2", text: "With the lamp at 10 cm, the Elodea produced 34 bubbles per minute.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f3", text: "With the lamp at 40 cm, the Elodea produced 9 bubbles per minute.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f4", text: "The bubbles are oxygen released by photosynthesis.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f5", text: "As the lamp moves further away, light intensity falls, so the rate of photosynthesis and the bubble count fall.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f6", text: "The control, tank C, was kept in the dark and produced 0 bubbles per minute.", topicHint: "Effect of light intensity on photosynthesis" },
    { id: "f7", text: "A pinch of sodium bicarbonate was added to the water to supply carbon dioxide.", topicHint: "Effect of light intensity on photosynthesis" },
  ],
  pages: 1,
};

/** What fixture 1 shows about the student (mock mode). */
const FIXTURE1_MEMORY: MemoryOutput = {
  notes: [
    { kind: "explaining", text: "You explain a process by naming what goes in and what comes out.", sameAs: null, meant: null, heard: null },
    { kind: "mixups", text: "You said oxygen leaves a plant through the roots; it leaves through the stomata in the leaves.", sameAs: null, meant: null, heard: null },
  ],
  outdated: [],
};

// ------------------------------------------------------------------ prompt parsing

const textOf = (content: readonly LlmContent[]): string =>
  content.map((c) => (c.type === "text" ? c.text : "")).join("\n");

/** Segments are the "[id] text" lines after the transcript heading of the prompt. */
function parseSegments(prompt: string): Segment[] {
  const at = prompt.search(/^(?:Full transcript|Transcript(?: \(for context[^)]*\))?):$/m);
  if (at < 0) return [];
  const segments: Segment[] = [];
  for (const line of prompt.slice(at).split("\n").slice(1)) {
    const m = /^\[([^\]]+)\] (.*)$/.exec(line);
    if (!m) continue;
    const seq = segments.length;
    segments.push({ id: m[1]!, seq, text: m[2]!, startMs: seq * 1000, endMs: seq * 1000 + 900 });
  }
  return segments;
}

/** Mock speech script: the sentences unchanged (mock mode has no voice that needs Devanagari). */
function echoSpeechScript(prompt: string): SpeechScriptOutput {
  const at = prompt.indexOf(SPEECH_SCRIPT_INPUT_HEADING);
  if (at < 0) return { sentences: [] };
  try {
    const parsed: unknown = JSON.parse(prompt.slice(at + SPEECH_SCRIPT_INPUT_HEADING.length).trim());
    return { sentences: Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [] };
  } catch {
    return { sentences: [] };
  }
}

const isFixture1 = (segments: readonly Segment[]): boolean =>
  normaliseText(segments.map((s) => s.text).join(" ")) === normaliseText(FIXTURE1_TEXT);

/** The first 6 words, verbatim (original spacing kept). */
const firstSixWords = (text: string): string => /^\s*(\S+(?:\s+\S+){0,5})/.exec(text)?.[1] ?? text.trim();
const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

// ------------------------------------------------------------------ demo outputs

function demoOutline(segments: readonly Segment[]): OutlineOutput {
  const spoken = segments.filter((s) => s.text.trim().length > 0);
  const doubts = detectParkedDoubts(segments).map((d, i) => ({
    id: `d${i + 1}`,
    question: d.quote,
    quote: d.quote,
    topicId: "t1" as string | null,
  }));
  return {
    topics: spoken.length ? [{ id: "t1", title: "Your session (demo)", segmentIds: spoken.map((s) => s.id) }] : [],
    doubts,
  };
}

function demoTopic(segments: readonly Segment[]): TopicOutput {
  const spoken = segments.filter((s) => s.text.trim().length > 0);
  let picks = spoken.filter((s) => wordCount(s.text) >= 6).slice(0, 4);
  if (picks.length === 0) {
    const longest = [...spoken].sort((a, b) => wordCount(b.text) - wordCount(a.text))[0];
    picks = longest ? [longest] : [];
  }
  return {
    keyPoints: picks.map((s, i) => ({
      statement: "Demo mode: simulated key point",
      importance: i === 0 ? ("core" as const) : ("supporting" as const),
      source: "general" as const,
      notesError: null,
      needs: [{ idea: "Demo mode: simulated idea", said: "stated" as const }],
      rationale: "Demo mode.",
      verdict: "solid" as const,
      evidence: firstSixWords(s.text),
      correction: null,
    })),
  };
}

function demoDoubts(prompt: string): DoubtsOutput {
  const ids = [...prompt.matchAll(/^- ([\w-]+): /gm)].map((m) => m[1]!);
  return { answers: ids.map((doubtId) => ({ doubtId, answer: "Demo mode: connect Workers AI to get a real answer." })) };
}

/**
 * Mock learning: fixture 1's two notes, or one honest demo note for any other session. A note already known (same
 * text) is confirmed with its id instead of added again, like the real model is told to.
 */
function demoMemory(prompt: string, fixture1: boolean): MemoryOutput {
  const at = prompt.indexOf(KNOWN_NOTES_HEADING);
  const known = at < 0 ? [] : [...prompt.slice(at).matchAll(/^- \[(n\d+)\] \([^)]*\) (.*)$/gm)].map((m) => ({ id: m[1]!, text: m[2]! }));
  const notes = fixture1
    ? FIXTURE1_MEMORY.notes
    : [{ kind: "explaining" as const, text: "Demo mode: connect Workers AI and Rewise learns how you talk, the words you use and how you explain.", sameAs: null, meant: null, heard: null }];
  return {
    notes: notes.map((n) => ({ ...n, sameAs: known.find((k) => k.text === n.text)?.id ?? null })),
    outdated: [],
  };
}

function demoMaterial(prompt: string, options: FakeLlmOptions): MaterialOutput {
  const link = /^Link: (.*)\. The material follows\./m.exec(prompt)?.[1];
  if (link !== undefined && !/elodea/i.test(link)) {
    let host = link;
    try {
      host = new URL(link).hostname;
    } catch {
      /* keep the raw text */
    }
    return {
      title: `Demo link: ${host}`,
      topics: ["Demo"],
      facts: [{ text: `Demo mode: connect Workers AI to read ${host}.`, topicHint: "Demo" }],
    };
  }
  const fileName = link ?? /^File: (.*) \((?:pdf|image)\)\./m.exec(prompt)?.[1] ?? "";
  if (/elodea/i.test(fileName)) {
    const d = options.elodeaDigest ?? ELODEA_DIGEST;
    return { title: d.title, topics: d.topics, facts: d.facts.map((f) => ({ text: f.text, topicHint: f.topicHint })) };
  }
  return {
    title: "Demo material",
    topics: ["Demo"],
    facts: [{ text: "Demo mode: connect Workers AI to read this material.", topicHint: "Demo" }],
  };
}

// ------------------------------------------------------------------ client

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    if (signal?.aborted) return reject(new LlmError("aborted", false));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LlmError("aborted", false));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export function createFakeLlm(options: FakeLlmOptions = {}): LlmClient {
  const delay = (purpose: string): number => options.delayMs ?? DEFAULT_DELAYS[purpose] ?? 300;

  return {
    kind: "fake",

    async structured<T>(request: LlmStructuredRequest<T>, signal?: AbortSignal): Promise<T> {
      await sleep(delay(request.purpose), signal);
      const prompt = textOf(request.content);
      const segments = parseSegments(prompt);
      const fixture1 = isFixture1(segments);
      let output: unknown;
      switch (request.purpose) {
        case "outline":
          output = fixture1 ? FIXTURE1_OUTLINE : demoOutline(segments);
          break;
        case "topic":
          output = fixture1 ? FIXTURE1_TOPIC : demoTopic(segments);
          break;
        case "doubts":
          output = fixture1 ? FIXTURE1_DOUBTS : demoDoubts(prompt);
          break;
        case "material":
          output = demoMaterial(prompt, options);
          break;
        case "speech":
          output = echoSpeechScript(prompt);
          break;
        case "recap-cut":
          output = { expendable: [] }; // mock recaps are short: nothing to cut
          break;
        case "memory":
          output = demoMemory(prompt, fixture1);
          break;
        case "practice-check":
          output = demoPracticeCheck(prompt);
          break;
        default:
          throw new LlmError(`fake LLM has no output for purpose "${request.purpose}"`, false);
      }
      const parsed = request.schema.safeParse(output);
      if (!parsed.success) throw new LlmError("fake output failed its own schema", false, parsed.error);
      return parsed.data;
    },

    async *streamText(request: LlmTextRequest, signal?: AbortSignal): AsyncIterable<string> {
      // Mock resizing and speech lines are instant: they hand their text back, and demo timing should not change.
      const echo = request.purpose === RECAP_RESIZE_PURPOSE || request.purpose === SPEECH_LINE_PURPOSE;
      if (!echo) await sleep(delay("outline"), signal);
      const prompt = textOf(request.content);
      // Mock resizing hands the draft back as it was (the pipeline keeps the draft when nothing got closer); a mock
      // speech line is the sentence as it was (the voice then reads the shown text).
      const text =
        echo
          ? prompt
          : request.purpose === "resource:exam-answer" && /^Topic: Photosynthesis$/m.test(prompt)
            ? FIXTURE1_EXAM_ANSWER
            : request.purpose === "resource:practice"
              ? demoPractice(request.system)
              : request.purpose === TUTOR_PURPOSE
                ? demoTutor(prompt)
                : "Demo mode: connect Workers AI to generate this. In live mode this text is written from your own explanation.";
      const chunkDelay = options.delayMs === 0 ? 0 : 25;
      for (let i = 0; i < text.length; i += 40) {
        await sleep(chunkDelay, signal);
        yield text.slice(i, i + 40);
      }
    },
  };
}

/**
 * Mock Talk it through: an opening (in Hinglish for fixture 1's report, as the sample session speaks), or an honest
 * demo reply that names what the student asked. Several sentences, so the phone's sentence-by-sentence voice and the
 * barge-in path have something to work on.
 */
function demoTutor(prompt: string): string {
  if (prompt.includes(TUTOR_OPEN_LINE)) {
    return /chlorophyll/i.test(prompt)
      ? "Chalo, baat karte hain. Chlorophyll wala point reh gaya tha, wahan se shuru karein, ya tumhara koi aur doubt hai?"
      : "Let's talk it through. Do you want to start with what you missed, or ask me a doubt?";
  }
  const turns = prompt.split(TUTOR_TURNS_HEADING)[1] ?? "";
  const asked = [...turns.matchAll(/^Student: (.*)$/gm)].at(-1)?.[1]?.trim() ?? "";
  return `Demo mode: in live mode Rewise answers you out loud, in your own words. You asked: ${asked || "nothing yet"}. Connect Workers AI to hear a real answer.`;
}

/** One demo question per type the practice prompt asks for (its "- [TAG] ..." rule lines), in the tagged format. */
const DEMO_PRACTICE: Record<string, string> = {
  MCQ: "[MCQ] Demo mode: which of these is the demo answer?\nA) This one\nB) Not this\nC) Nor this\nD) Nor this one\nAnswer: A\nWhy: In demo mode the first option is right.",
  "TRUE-FALSE": "[TRUE-FALSE] Demo mode: this statement is true.\nAnswer: True\nWhy: Demo statements are true.",
  FILL: "[FILL] Demo mode: the missing word is ____.\nAnswer: demo\nWhy: The demo word fills the blank.",
  SHORT: "[SHORT] Demo mode: name the demo answer.\nAnswer: The demo answer.\nKey words: demo\nWhy: Connect Workers AI for real questions.",
  LONG: "[LONG] Demo mode: explain why the demo works.\nAnswer: It works because the fake model writes it.\nKey words: fake / mock; model\nWhy: Connect Workers AI for real questions.",
};

function demoPractice(system: string): string {
  const tags = [...system.matchAll(/^- \[([A-Z-]+)\]/gm)].map((m) => m[1]!).filter((t) => t in DEMO_PRACTICE);
  return (tags.length ? tags : ["SHORT"]).map((t, i) => `${i + 1}. ${DEMO_PRACTICE[t]}`).join("\n\n");
}

/** Demo grading: an answer that shares a word of four letters or more with the model answer is correct. */
function demoPracticeCheck(prompt: string): PracticeCheckOutput {
  const model = /^Model answer: (.*)$/m.exec(prompt)?.[1] ?? "";
  const answer = prompt.split("The student's answer:\n")[1] ?? "";
  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const shared = [...words(answer)].some((w) => words(model).has(w));
  return shared
    ? { needs: [{ idea: "The model answer's idea", said: "stated" }], verdict: "correct", feedback: "Demo check: your answer matches the model answer." }
    : { needs: [{ idea: "The model answer's idea", said: "absent" }], verdict: "wrong", feedback: "Demo check: compare your answer with the model answer." };
}
