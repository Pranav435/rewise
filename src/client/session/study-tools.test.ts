import { describe, expect, it } from "vitest";
import type { ResourceRequest } from "@shared/api";
import type { SessionTools } from "@shared/study-tools";
import { createStudyTools, type StudyToolsDeps } from "./study-tools";

const recap = { kind: "recap", report: { sessionId: "s1" } } as unknown as ResourceRequest;
const answer = { kind: "exam-answer", topic: { id: "t1" } } as unknown as ResourceRequest;

/** A stream that yields its chunks once released, so a test can look while a tool is being made. */
function gated(chunks: string[]) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  async function* stream(_sessionId: string, _request: ResourceRequest, signal: AbortSignal) {
    yield chunks[0]!;
    await gate;
    if (signal.aborted) return;
    for (const c of chunks.slice(1)) yield c;
  }
  return { stream, release };
}

function setup(over: Partial<StudyToolsDeps> & { saved?: Map<string, SessionTools>; account?: Map<string, SessionTools> } = {}) {
  const saved = over.saved ?? new Map<string, SessionTools>();
  const account = over.account ?? null;
  const puts: SessionTools[] = [];
  let clock = 1000;
  const tools = createStudyTools({
    stream: async function* () {
      yield "Your ";
      yield "recap.";
    },
    local: {
      getTools: async (id) => saved.get(id) ?? null,
      saveTools: async (t) => void saved.set(t.sessionId, t),
    },
    remote: account
      ? {
          getTools: async (id) => account.get(id) ?? null,
          putTools: async (t) => {
            puts.push(t);
            account.set(t.sessionId, t);
          },
        }
      : null,
    now: () => clock,
    keeps: (id) => !id.startsWith("sample-"),
    log: () => undefined,
    ...over,
  });
  return { tools, saved, puts, tick: (ms: number) => (clock += ms) };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(check()).toBe(true);
};

describe("study tools", () => {
  it("makes a tool in the background, shows it as it is written, and keeps it with its session", async () => {
    const g = gated(["Your ", "recap."]);
    const { tools, saved } = setup({ stream: g.stream });
    await tools.load("s1");
    tools.make("s1", recap);
    await until(() => tools.get("s1", "recap").making?.text === "Your ");
    expect(tools.get("s1", "recap").saved).toBeNull();
    g.release();
    await until(() => tools.get("s1", "recap").saved !== null);
    expect(tools.get("s1", "recap")).toMatchObject({ making: null, failed: false, saved: { text: "Your recap.", kind: "recap" } });
    await tools.settled();
    expect(saved.get("s1")?.tools.map((t) => t.text)).toEqual(["Your recap."]);
  });

  it("asked again while it is being made, it carries on with the one already started", async () => {
    let started = 0;
    const g = gated(["a", "b"]);
    const { tools } = setup({
      stream: (...args) => {
        started++;
        return g.stream(...args);
      },
    });
    tools.make("s1", recap);
    tools.make("s1", recap);
    g.release();
    await until(() => tools.get("s1", "recap").saved !== null);
    expect(started).toBe(1);
  });

  it("a saved tool comes back for its session; making it again replaces it, always newer", async () => {
    const saved = new Map<string, SessionTools>([
      ["s1", { sessionId: "s1", tools: [{ key: "recap", kind: "recap", text: "Old.", madeAt: 5000 }], updatedAt: 5000 }],
    ]);
    const { tools } = setup({ saved });
    expect(tools.loaded("s1")).toBe(false);
    await tools.load("s1");
    expect(tools.loaded("s1")).toBe(true);
    expect(tools.get("s1", "recap").saved?.text).toBe("Old.");
    tools.make("s1", recap); // the clock (1000) is behind the saved copy's
    await until(() => tools.get("s1", "recap").saved?.text === "Your recap.");
    await tools.settled();
    expect(saved.get("s1")?.tools).toEqual([{ key: "recap", kind: "recap", text: "Your recap.", madeAt: 5001 }]);
  });

  it("a failed try keeps the copy made before", async () => {
    const saved = new Map<string, SessionTools>([
      ["s1", { sessionId: "s1", tools: [{ key: "exam-answer:t1", kind: "exam-answer", text: "Kept.", madeAt: 1 }], updatedAt: 1 }],
    ]);
    const { tools } = setup({
      saved,
      // eslint-disable-next-line require-yield
      stream: async function* () {
        throw new Error("offline");
      },
    });
    await tools.load("s1");
    tools.make("s1", answer);
    await until(() => tools.get("s1", "exam-answer:t1").failed);
    expect(tools.get("s1", "exam-answer:t1")).toMatchObject({ making: null, saved: { text: "Kept." } });
    await tools.settled();
    expect(saved.get("s1")?.tools[0]?.text).toBe("Kept.");
  });

  it("nothing written is a failure, not an empty tool", async () => {
    const { tools, saved } = setup({ stream: async function* () {} });
    tools.make("s1", recap);
    await until(() => tools.get("s1", "recap").failed);
    expect(tools.get("s1", "recap").saved).toBeNull();
    await tools.settled();
    expect(saved.size).toBe(0);
  });

  it("signed in: takes the account's newer tools, and sends up what only this phone has", async () => {
    const saved = new Map<string, SessionTools>([
      [
        "s1",
        {
          sessionId: "s1",
          tools: [
            { key: "recap", kind: "recap", text: "Phone's old recap.", madeAt: 10 },
            { key: "exam-answer:t1", kind: "exam-answer", text: "Made offline.", madeAt: 12 },
          ],
          updatedAt: 12,
        },
      ],
    ]);
    const account = new Map<string, SessionTools>([
      ["s1", { sessionId: "s1", tools: [{ key: "recap", kind: "recap", text: "Other phone's recap.", madeAt: 20 }], updatedAt: 20 }],
    ]);
    const { tools, puts } = setup({ saved, account });
    await tools.load("s1");
    expect(tools.get("s1", "recap").saved?.text).toBe("Other phone's recap.");
    expect(tools.get("s1", "exam-answer:t1").saved?.text).toBe("Made offline.");
    expect(saved.get("s1")?.tools.map((t) => t.text).sort()).toEqual(["Made offline.", "Other phone's recap."]);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.tools.map((t) => t.key).sort()).toEqual(["exam-answer:t1", "recap"]);
  });

  it("signed in on a new phone: the account's tools are there, and a new one goes to the account", async () => {
    const account = new Map<string, SessionTools>([
      ["s1", { sessionId: "s1", tools: [{ key: "recap", kind: "recap", text: "From the account.", madeAt: 20 }], updatedAt: 20 }],
    ]);
    const { tools, puts, saved } = setup({ account });
    await tools.load("s1");
    expect(tools.get("s1", "recap").saved?.text).toBe("From the account.");
    expect(puts).toHaveLength(0);
    expect(saved.get("s1")?.tools).toHaveLength(1);
    tools.make("s1", answer);
    await until(() => tools.get("s1", "exam-answer:t1").saved !== null);
    await tools.settled();
    expect(account.get("s1")?.tools.map((t) => t.key).sort()).toEqual(["exam-answer:t1", "recap"]);
  });

  it("the sample's tools are shown for this visit but never saved", async () => {
    const { tools, saved } = setup();
    expect(tools.loaded("sample-1")).toBe(true);
    tools.make("sample-1", recap);
    await until(() => tools.get("sample-1", "recap").saved !== null);
    await tools.settled();
    expect(saved.size).toBe(0);
  });

  it("a deleted session's tools stop being made and are dropped", async () => {
    const g = gated(["a", "b"]);
    const { tools, saved } = setup({ stream: g.stream });
    tools.make("s1", recap);
    await until(() => tools.get("s1", "recap").making !== null);
    tools.forget("s1");
    expect(tools.get("s1", "recap")).toEqual({ saved: null, making: null, failed: false });
    g.release();
    await new Promise((r) => setTimeout(r, 0));
    await tools.settled();
    expect(tools.get("s1", "recap").saved).toBeNull();
    expect(saved.size).toBe(0);
  });

  it("gives the same snapshot until a tool changes", async () => {
    const { tools } = setup();
    expect(tools.get("s1", "recap")).toBe(tools.get("s1", "recap"));
    tools.make("s1", recap);
    const during = tools.get("s1", "recap");
    expect(tools.get("s1", "recap")).toBe(during);
    await until(() => tools.get("s1", "recap").saved !== null);
    expect(tools.get("s1", "recap")).not.toBe(during);
  });
});
