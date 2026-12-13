import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ANALYSIS_MODEL, LOCAL_MODEL, STRUCTURED_SEED, STRUCTURED_TEMPERATURE, VISION_MODEL } from "@shared/config";
import { LlmError, LlmQuotaError } from "@shared/llm";
import { toJsonSchema } from "./json-schema";
import { pdfToMarkdown, resolveLlm } from "./select";
import {
  bindingTransport,
  createWorkersAiLlm,
  jsonObjectIn,
  LlmUnavailableError,
  openAiTransport,
  restTransport,
  workersAiError,
  type AiBinding,
  type ChatBody,
  type ChatTransport,
  type Usage,
} from "./workers-ai";

const Schema = z.object({ answer: z.string(), n: z.number().int().min(1) });
const ask = { purpose: "p", system: "SYS", content: [{ type: "text" as const, text: "hi" }], schema: Schema, jsonSchema: toJsonSchema(Schema), effort: "low" as const, maxTokens: 100 };

const completion = (content: unknown, finish = "stop", usage: Record<string, number> = { prompt_tokens: 10, completion_tokens: 5, neurons: 1.5 }) => ({
  choices: [{ index: 0, message: { role: "assistant", content, reasoning_content: "thinking..." }, finish_reason: finish }],
  usage,
});

const sse = (events: unknown[]): ReadableStream<Uint8Array> =>
  new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\r\n\r\n`).join("")).body!;

function fakeTransport(reply: { complete?: () => unknown; stream?: () => ReadableStream<Uint8Array> }) {
  const bodies: ChatBody[] = [];
  const transport: ChatTransport = {
    complete: async (body) => (bodies.push(body), reply.complete ? reply.complete() : completion("{}")),
    stream: async (body) => (bodies.push(body), reply.stream ? reply.stream() : sse(["[DONE]"])),
  };
  return { bodies, transport };
}

describe("workers ai adapter: structured", () => {
  it("puts the JSON Schema in the system prompt (no forced grammar), joins text, sets reasoning effort; parses and reports usage", async () => {
    const usage: Usage[] = [];
    const { bodies, transport } = fakeTransport({ complete: () => completion('{"answer":"hi","n":2}') });
    const out = await createWorkersAiLlm({ transport, onUsage: (u) => usage.push(u) }).structured({
      ...ask,
      content: [
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ],
      effort: "medium",
      maxTokens: 1234,
    });
    expect(out).toEqual({ answer: "hi", n: 2 });
    const body = bodies[0]!;
    expect(body).toMatchObject({ model: ANALYSIS_MODEL, max_tokens: 1234, reasoning_effort: "medium" });
    // Marking is low and seeded: the same session marked twice comes out the same.
    expect(body).toMatchObject({ temperature: STRUCTURED_TEMPERATURE, seed: STRUCTURED_SEED });
    expect(body).not.toHaveProperty("response_format");
    expect(body).not.toHaveProperty("stream");
    const [system, user] = body.messages;
    expect(system!.role).toBe("system");
    expect(system!.content).toMatch(/^SYS\n\nOutput format: reply with one JSON object and nothing else/);
    expect(system!.content).toContain(JSON.stringify(toJsonSchema(Schema)));
    expect(user).toEqual({ role: "user", content: "one\n\ntwo" });
    expect(usage).toEqual([{ model: ANALYSIS_MODEL, neurons: 1.5, promptTokens: 10, completionTokens: 5 }]);
  });

  it("a retry keeps the low temperature but a fresh seed, so an unusable output is not repeated", async () => {
    const { bodies, transport } = fakeTransport({ complete: () => completion('{"answer":"hi","n":2}') });
    const llm = createWorkersAiLlm({ transport });
    await llm.structured({ ...ask, retry: true });
    await llm.structured({ ...ask, retry: true });
    for (const body of bodies) {
      expect(body.temperature).toBe(STRUCTURED_TEMPERATURE);
      expect(body.seed).toEqual(expect.any(Number));
      expect(body.seed).not.toBe(STRUCTURED_SEED);
    }
  });

  it("reads JSON wrapped in a code fence or a sentence", async () => {
    for (const content of ['```json\n{"answer":"a","n":1}\n```', 'Here you go: {"answer":"a","n":1} Done.']) {
      const { transport } = fakeTransport({ complete: () => completion(content) });
      expect(await createWorkersAiLlm({ transport }).structured(ask)).toEqual({ answer: "a", n: 1 });
    }
    expect(jsonObjectIn("no braces")).toBe("no braces");
  });

  it("uses the configured model", async () => {
    const { bodies, transport } = fakeTransport({ complete: () => completion('{"answer":"a","n":1}') });
    await createWorkersAiLlm({ transport, model: "@cf/google/gemma-4-26b-a4b-it" }).structured(ask);
    expect(bodies[0]!.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });

  it("schema failures and invalid JSON are retryable; truncation and content filtering are not", async () => {
    const run = (complete: () => unknown) => createWorkersAiLlm({ transport: fakeTransport({ complete }).transport }).structured(ask);
    await expect(run(() => completion('{"answer":"x"}'))).rejects.toMatchObject({ message: "model output failed schema validation", retryable: true });
    await expect(run(() => completion('{"answer":'))).rejects.toMatchObject({ message: "model returned invalid JSON", retryable: true });
    await expect(run(() => completion('{"answer":"cut', "length"))).rejects.toMatchObject({ message: "model output hit max_tokens", retryable: false });
    await expect(run(() => completion("{}", "content_filter"))).rejects.toMatchObject({ retryable: false });
    await expect(run(() => ({ choices: [] }))).rejects.toMatchObject({ retryable: true });
  });

  it("sends an image to the vision model as a data URL part, without reasoning effort", async () => {
    const { bodies, transport } = fakeTransport({ complete: () => completion('{"answer":"a","n":1}') });
    await createWorkersAiLlm({ transport }).structured({ ...ask, content: [{ type: "image", mediaType: "image/png", base64: "REVG" }, { type: "text", text: "read it" }] });
    const body = bodies[0]!;
    expect(body.model).toBe(VISION_MODEL);
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.messages[1]!.content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,REVG" } },
      { type: "text", text: "read it" },
    ]);
  });

  it("turns a PDF into text first, and refuses a PDF without a converter", async () => {
    const seen: string[] = [];
    const { bodies, transport } = fakeTransport({ complete: () => completion('{"answer":"a","n":1}') });
    await createWorkersAiLlm({ transport, pdfToText: async (b64) => (seen.push(b64), "# Notes\nElodea bubbles") }).structured({
      ...ask,
      content: [{ type: "pdf", base64: "QUJD" }, { type: "text", text: "digest it" }],
    });
    expect(seen).toEqual(["QUJD"]);
    expect(bodies[0]!.model).toBe(ANALYSIS_MODEL);
    expect(bodies[0]!.messages[1]!.content).toBe("<document_text>\n# Notes\nElodea bubbles\n</document_text>\n\ndigest it");
    await expect(createWorkersAiLlm({ transport }).structured({ ...ask, content: [{ type: "pdf", base64: "QUJD" }] })).rejects.toMatchObject({ retryable: false });
    const failing = createWorkersAiLlm({ transport, pdfToText: async () => Promise.reject(new Error("bad pdf")) });
    await expect(failing.structured({ ...ask, content: [{ type: "pdf", base64: "QUJD" }] })).rejects.toMatchObject({ message: "could not read the PDF", retryable: false });
  });

  it("a caller abort is not retryable; a timeout is; a network failure is", async () => {
    const hang: ChatTransport = {
      // Like fetch: rejects at once on an already-aborted signal, otherwise when it aborts.
      complete: (_b, signal) =>
        new Promise((_r, reject) => {
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
      stream: () => Promise.reject(new Error("unused")),
    };
    const caller = new AbortController();
    const aborted = createWorkersAiLlm({ transport: hang }).structured(ask, caller.signal);
    caller.abort();
    await expect(aborted).rejects.toMatchObject({ message: "request aborted", retryable: false });
    await expect(createWorkersAiLlm({ transport: hang, timeoutMs: 10 }).structured(ask)).rejects.toMatchObject({ message: "Workers AI request timed out", retryable: true });
    const down: ChatTransport = { complete: () => Promise.reject(new TypeError("fetch failed")), stream: () => Promise.reject(new TypeError("fetch failed")) };
    await expect(createWorkersAiLlm({ transport: down }).structured(ask)).rejects.toMatchObject({ message: "connection to Workers AI failed", retryable: true });
  });
});

describe("workers ai adapter: streamText", () => {
  const textAsk = { purpose: "resource:recap", system: "S", content: [{ type: "text" as const, text: "t" }], effort: "high" as const, maxTokens: 50 };

  it("yields content deltas, skips reasoning deltas, stops at [DONE] and reports usage", async () => {
    const usage: Usage[] = [];
    const { bodies, transport } = fakeTransport({
      stream: () =>
        sse([
          { choices: [{ delta: { reasoning_content: "hmm" } }] },
          { choices: [{ delta: { content: "Hel" } }] },
          { choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] },
          { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, neurons: 0.5 } },
          "[DONE]",
        ]),
    });
    const chunks: string[] = [];
    for await (const c of createWorkersAiLlm({ transport, onUsage: (u) => usage.push(u) }).streamText(textAsk)) chunks.push(c);
    expect(chunks).toEqual(["Hel", "lo"]);
    expect(bodies[0]).toMatchObject({ model: ANALYSIS_MODEL, max_tokens: 50, reasoning_effort: "high" });
    // Writing keeps the model's own sampling.
    expect(bodies[0]).not.toHaveProperty("temperature");
    expect(bodies[0]).not.toHaveProperty("seed");
    expect(bodies[0]!.messages[0]!.content).toBe("S");
    expect(usage).toEqual([{ model: ANALYSIS_MODEL, neurons: 0.5, promptTokens: 3, completionTokens: 2 }]);
  });

  it("reads the older { response } stream shape, and a length finish ends normally", async () => {
    const { transport } = fakeTransport({ stream: () => sse([{ response: "a" }, { response: "b" }, { choices: [{ delta: {}, finish_reason: "length" }] }, "[DONE]"]) });
    const chunks: string[] = [];
    for await (const c of createWorkersAiLlm({ transport }).streamText(textAsk)) chunks.push(c);
    expect(chunks).toEqual(["a", "b"]);
  });

  it("an unreadable event and a content filter finish fail", async () => {
    const read = async (stream: () => ReadableStream<Uint8Array>) => {
      const out: string[] = [];
      for await (const c of createWorkersAiLlm({ transport: fakeTransport({ stream }).transport }).streamText(textAsk)) out.push(c);
      return out;
    };
    await expect(read(() => sse(["{not json"]))).rejects.toMatchObject({ retryable: true });
    await expect(read(() => sse([{ choices: [{ delta: { content: "x" }, finish_reason: "content_filter" }] }]))).rejects.toMatchObject({ retryable: false });
  });
});

describe("workers ai transports and errors", () => {
  it("maps Workers AI codes and HTTP statuses", () => {
    expect(workersAiError(4006)).toMatchObject({ message: "Workers AI daily free allocation used up (4006)", retryable: false });
    expect(workersAiError(4006)).toBeInstanceOf(LlmQuotaError);
    expect(workersAiError(3040)).not.toBeInstanceOf(LlmQuotaError);
    expect(workersAiError(3040)).toMatchObject({ message: "Workers AI error 3040", retryable: true });
    expect(workersAiError(undefined, 429).retryable).toBe(true);
    expect(workersAiError(undefined, 500).retryable).toBe(true);
    expect(workersAiError(5007, 400)).toMatchObject({ message: "Workers AI error 5007 (HTTP 400)", retryable: false });
  });

  it("REST: posts to the account's chat completions URL with the bearer token, and maps error bodies", async () => {
    const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
    let status = 200;
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return status === 200
        ? new Response(JSON.stringify(completion('{"answer":"a","n":1}')), { headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({ success: false, errors: [{ code: 4006, message: "you have used up your daily free allocation" }] }), { status });
    };
    const llm = createWorkersAiLlm({ transport: restTransport({ accountId: "acct123", apiToken: "tok", fetch: fetchImpl }) });
    expect(await llm.structured(ask)).toEqual({ answer: "a", n: 1 });
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1/chat/completions");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok");
    expect(calls[0]!.body).toMatchObject({ model: ANALYSIS_MODEL });
    status = 429;
    const error = await llm.structured(ask).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ message: "Workers AI daily free allocation used up (4006)", retryable: false });
  });

  it("binding: runs the model with the body and signal; maps thrown errors by code without their text", async () => {
    const runs: Array<{ model: string; inputs: unknown; signal: unknown }> = [];
    let fail = false;
    const ai: AiBinding = {
      run: async (model, inputs, options) => {
        runs.push({ model, inputs, signal: options?.signal });
        if (fail) throw new Error("AiError: 3040: Capacity temporarily exceeded for user prompt about photosynthesis");
        return (inputs as { stream?: boolean }).stream ? sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]) : completion('{"answer":"a","n":1}');
      },
      toMarkdown: async () => ({ format: "markdown", data: "x" }),
    };
    const llm = createWorkersAiLlm({ transport: bindingTransport(ai) });
    expect(await llm.structured(ask)).toEqual({ answer: "a", n: 1 });
    expect(runs[0]!.model).toBe(ANALYSIS_MODEL);
    expect(runs[0]!.signal).toBeInstanceOf(AbortSignal);
    const chunks: string[] = [];
    for await (const c of llm.streamText({ ...ask, effort: "low" })) chunks.push(c);
    expect(chunks).toEqual(["ok"]);
    expect(runs[1]!.inputs).toMatchObject({ stream: true });
    fail = true;
    const error = await llm.structured(ask).catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "Workers AI error 3040", retryable: true });
    expect((error as Error).message).not.toContain("photosynthesis");
  });

  it("OpenAI-compatible: posts to <base>/chat/completions with the given headers and reasoning effort; HTTP errors are unavailability", async () => {
    const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    let status = 200;
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      if (status !== 200) return new Response("<html>error 1033</html>", { status });
      return init?.body && String(init.body).includes('"stream":true')
        ? new Response(sse([{ choices: [{ delta: { reasoning_content: "hmm" } }] }, { choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }, "[DONE]"]))
        : new Response(JSON.stringify(completion('{"answer":"a","n":1}')));
    };
    const llm = createWorkersAiLlm({
      kind: "local",
      model: LOCAL_MODEL,
      transport: openAiTransport({ baseUrl: "https://llm.example/v1/", headers: { authorization: "Bearer s3cret" }, fetch: fetchImpl }),
    });
    expect(llm.kind).toBe("local");
    expect(await llm.structured({ ...ask, effort: "medium" })).toEqual({ answer: "a", n: 1 });
    expect(calls[0]!.url).toBe("https://llm.example/v1/chat/completions");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer s3cret");
    // A model outside @cf/ gets the effort too: the Studio's server would otherwise reason at high.
    expect(calls[0]!.body).toMatchObject({ model: LOCAL_MODEL, reasoning_effort: "medium" });
    expect(calls[0]!.body).not.toHaveProperty("response_format");
    const grammar = createWorkersAiLlm({ kind: "local", grammar: true, transport: openAiTransport({ baseUrl: "https://llm.example/v1", fetch: fetchImpl }) });
    await grammar.structured(ask);
    expect(calls[1]!.body).toMatchObject({ response_format: { type: "json_schema", json_schema: { name: "output", schema: toJsonSchema(Schema), strict: true } } });
    for await (const _ of grammar.streamText({ ...ask, effort: "low" })) void _;
    expect(calls[2]!.body).not.toHaveProperty("response_format");
    calls.length = 0;
    const words: string[] = [];
    for await (const d of llm.streamText({ ...ask, effort: "low" })) words.push(d);
    expect(words).toEqual(["Hi"]);

    // Down, busy or timed out: unavailable (the fallback skips the Studio for a while). Another 4xx: this request only.
    for (const [code, unavailable] of [[530, true], [502, true], [503, true], [429, true], [401, false], [413, false]] as const) {
      status = code;
      const error = await llm.structured(ask).catch((e: unknown) => e);
      expect(error instanceof LlmUnavailableError).toBe(unavailable);
      expect(error).toMatchObject({ message: `local model error (HTTP ${code})`, retryable: unavailable });
    }
    status = 200;
    const down: ChatTransport = { complete: () => Promise.reject(new TypeError("fetch failed")), stream: () => Promise.reject(new TypeError("fetch failed")) };
    const error = await createWorkersAiLlm({ kind: "local", transport: down }).structured(ask).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmUnavailableError);
    expect(error).toMatchObject({ message: "connection to local model failed", retryable: true });
  });

  it("binding: a non-stream reply to a stream request is a retryable failure", async () => {
    const ai: AiBinding = { run: async () => ({ not: "a stream" }), toMarkdown: async () => ({ format: "error" }) };
    const iter = createWorkersAiLlm({ transport: bindingTransport(ai) }).streamText({ ...ask, effort: "low" })[Symbol.asyncIterator]();
    await expect(iter.next()).rejects.toMatchObject({ retryable: true });
  });
});

describe("provider selection and PDF conversion", () => {
  const ai: AiBinding = {
    run: async () => completion("{}"),
    toMarkdown: async (file) => ({ format: "markdown", data: `converted ${file.name} (${file.blob.type}, ${file.blob.size} bytes)` }),
  };

  it("mock without a binding or with FORCE_MOCK; live with the binding", () => {
    expect(resolveLlm({}).mode).toBe("mock");
    expect(resolveLlm({ FORCE_MOCK: "1", AI: ai }).mode).toBe("mock");
    // Local dev without a Cloudflare login: the binding is there but cannot be reached.
    expect(resolveLlm({ AI_OFFLINE: "1", AI: ai }).mode).toBe("mock");
    const live = resolveLlm({ AI: ai });
    expect(live.mode).toBe("live");
    expect(live.llm.kind).toBe("workers-ai");
  });

  it("the local model with both URL and token (placeholders count as unset), Workers AI as backup, alone when offline", async () => {
    const local = { LOCAL_LLM_URL: "https://llm.example/v1", LOCAL_LLM_TOKEN: "s3cret" };
    expect(resolveLlm({ AI: ai, LOCAL_LLM_URL: local.LOCAL_LLM_URL }).llm.kind).toBe("workers-ai");
    expect(resolveLlm({ AI: ai, ...local, LOCAL_LLM_TOKEN: "your_local_llm_token_here" }).llm.kind).toBe("workers-ai");
    expect(resolveLlm({ AI: ai, ...local, FORCE_MOCK: "1" }).mode).toBe("mock");
    expect(resolveLlm({ AI: ai, ...local })).toMatchObject({ mode: "live", llm: { kind: "local" } });
    // No Cloudflare login locally: the Studio's model alone still gives real reports.
    expect(resolveLlm({ AI: ai, AI_OFFLINE: "1", ...local })).toMatchObject({ mode: "live", llm: { kind: "local" } });
    expect(resolveLlm({ ...local })).toMatchObject({ mode: "live", llm: { kind: "local" } });

    // The Studio unreachable: the call is answered by Workers AI, and logged.
    const events: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("tunnel down", { status: 530 });
    try {
      const backupAi: AiBinding = { ...ai, run: async () => completion('{"answer":"from workers ai","n":1}') };
      const { llm } = resolveLlm({ AI: backupAi, ...local }, { breaker: { openUntil: 0 }, log: (event, data) => events.push(`${event} ${data.purpose} ${data.reason}`) });
      expect(await llm.structured(ask)).toEqual({ answer: "from workers ai", n: 1 });
      expect(events).toEqual(["llm.fallback p local model error (HTTP 530)"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("converts PDF bytes with toMarkdown, and treats an error or empty result as unreadable", async () => {
    expect(await pdfToMarkdown(ai, "QUJD")).toBe("converted material.pdf (application/pdf, 3 bytes)");
    const bad: AiBinding = { ...ai, toMarkdown: async () => ({ format: "error", error: "unsupported" }) };
    await expect(pdfToMarkdown(bad, "QUJD")).rejects.toMatchObject({ retryable: false });
    const empty: AiBinding = { ...ai, toMarkdown: async () => ({ format: "markdown", data: "  " }) };
    await expect(pdfToMarkdown(empty, "QUJD")).rejects.toMatchObject({ retryable: false });
  });
});
