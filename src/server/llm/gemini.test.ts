import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ANALYSIS_MODEL } from "@shared/config";
import { LlmError } from "@shared/llm";
import { createGeminiLlm, GEMINI_API_BASE } from "./gemini";
import { toJsonSchema } from "./json-schema";

type Chunk = Record<string, unknown>;

/** One SSE event per chunk, CRLF line endings like the live API. */
const sse = (chunks: Chunk[]): Response =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const textChunk = (text: string, finishReason?: string, thought = false): Chunk => ({
  candidates: [{ content: { role: "model", parts: [{ text, ...(thought ? { thought: true } : {}) }] }, ...(finishReason ? { finishReason } : {}) }],
});

function textStream(parts: string[], finishReason = "STOP"): Response {
  return sse(parts.map((p, i) => textChunk(p, i === parts.length - 1 ? finishReason : undefined)));
}

function mockFetch(respond: () => Response) {
  const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({
      url: String(input instanceof Request ? input.url : input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return respond();
  };
  return { fetchImpl, requests };
}

const Schema = z.object({ answer: z.string(), n: z.number().int().min(1) });
const ask = { purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low" as const, maxTokens: 10 };

describe("gemini adapter", () => {
  it("sends model, key header, thinking level, JSON schema and inline files; parses the streamed JSON", async () => {
    const { fetchImpl, requests } = mockFetch(() => textStream(['{"answer":', '"hi","n":2}']));
    const llm = createGeminiLlm({ apiKey: "test-key", fetch: fetchImpl });
    const out = await llm.structured({
      purpose: "outline",
      system: "SYS",
      content: [
        { type: "pdf", base64: "QUJD" },
        { type: "image", mediaType: "image/png", base64: "REVG" },
        { type: "text", text: "hello" },
      ],
      schema: Schema,
      jsonSchema: toJsonSchema(Schema),
      effort: "medium",
      maxTokens: 1234,
    });
    expect(out).toEqual({ answer: "hi", n: 2 });

    const { url, body, headers } = requests[0]!;
    expect(url).toBe(`${GEMINI_API_BASE}/models/${ANALYSIS_MODEL}:streamGenerateContent?alt=sse`);
    expect(url).not.toContain("test-key");
    expect(headers.get("x-goog-api-key")).toBe("test-key");
    expect(body).toMatchObject({
      systemInstruction: { parts: [{ text: "SYS" }] },
      generationConfig: {
        maxOutputTokens: 1234,
        thinkingConfig: { thinkingLevel: "MEDIUM" },
        responseMimeType: "application/json",
      },
    });
    const config = body.generationConfig as Record<string, unknown>;
    expect(config.responseJsonSchema).toMatchObject({ type: "object", additionalProperties: false, required: ["answer", "n"] });
    expect(JSON.stringify(config.responseJsonSchema)).not.toMatch(/minimum|\$schema/);
    for (const key of ["temperature", "topP", "topK"]) expect(config).not.toHaveProperty(key);
    expect(body.contents).toEqual([
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "application/pdf", data: "QUJD" } },
          { inlineData: { mimeType: "image/png", data: "REVG" } },
          { text: "hello" },
        ],
      },
    ]);
  });

  it("uses the configured model instead of the default", async () => {
    const { fetchImpl, requests } = mockFetch(() => textStream(['{"answer":"a","n":1}']));
    await createGeminiLlm({ apiKey: "k", model: "gemini-4-carbon", fetch: fetchImpl }).structured(ask);
    expect(requests[0]!.url).toContain("/models/gemini-4-carbon:streamGenerateContent");
  });

  it("skips thought parts and chunks without candidates", async () => {
    const { fetchImpl } = mockFetch(() =>
      sse([textChunk("thinking about it", undefined, true), { usageMetadata: { totalTokenCount: 3 } }, textChunk('{"answer":"ok","n":3}', "STOP")]),
    );
    const out = await createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask);
    expect(out).toEqual({ answer: "ok", n: 3 });
  });

  it("rejects output that fails the schema as a retryable LlmError", async () => {
    const { fetchImpl } = mockFetch(() => textStream(['{"answer":"x"}']));
    await expect(createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).rejects.toMatchObject({ name: "LlmError", retryable: true });
  });

  it("rejects invalid JSON as retryable", async () => {
    const { fetchImpl } = mockFetch(() => textStream(['{"answer":']));
    await expect(createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).rejects.toMatchObject({ retryable: true });
  });

  it.each(["SAFETY", "PROHIBITED_CONTENT", "RECITATION"])("treats finishReason %s as a non-retryable decline", async (reason) => {
    const { fetchImpl } = mockFetch(() => textStream(["{}"], reason));
    await expect(createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).rejects.toMatchObject({ retryable: false });
  });

  it("treats a blocked prompt as a non-retryable decline", async () => {
    const { fetchImpl } = mockFetch(() => sse([{ promptFeedback: { blockReason: "SAFETY" } }]));
    await expect(createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).rejects.toMatchObject({ retryable: false });
  });

  it("MAX_TOKENS fails a structured call but ends a text stream normally", async () => {
    const { fetchImpl } = mockFetch(() => textStream(['{"answer":"cut'], "MAX_TOKENS"));
    const llm = createGeminiLlm({ apiKey: "k", fetch: fetchImpl });
    await expect(llm.structured(ask)).rejects.toMatchObject({ message: "model output hit maxOutputTokens", retryable: false });
    const chunks: string[] = [];
    for await (const c of llm.streamText({ purpose: "p", system: "s", content: [], effort: "low", maxTokens: 10 })) chunks.push(c);
    expect(chunks).toEqual(['{"answer":"cut']);
  });

  it("a stream that ends without a finish reason is a retryable failure", async () => {
    const { fetchImpl } = mockFetch(() => sse([textChunk('{"answer":"a","n":1}')]));
    await expect(createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).rejects.toMatchObject({ retryable: true });
  });

  it.each([
    [429, "RESOURCE_EXHAUSTED", true],
    [503, "UNAVAILABLE", true],
    [500, "INTERNAL", true],
    [400, "INVALID_ARGUMENT", false],
    [403, "PERMISSION_DENIED", false],
    [404, "NOT_FOUND", false],
  ])("maps HTTP %i (%s) to retryable=%s, without the response message", async (status, code, retryable) => {
    const { fetchImpl } = mockFetch(
      () => new Response(JSON.stringify({ error: { code: status, status: code, message: "details that may echo input" } }), { status, headers: { "content-type": "application/json" } }),
    );
    const error = await createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ retryable, message: `Gemini API error ${status} ${code}` });
  });

  it("maps a connection failure to a retryable error", async () => {
    const llm = createGeminiLlm({
      apiKey: "k",
      fetch: async () => {
        throw new TypeError("network down");
      },
    });
    await expect(llm.structured(ask)).rejects.toMatchObject({ retryable: true, message: "connection to Gemini failed" });
  });

  it("a caller abort is not retryable; a timeout is", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const caller = new AbortController();
    const aborted = createGeminiLlm({ apiKey: "k", fetch: hang }).structured(ask, caller.signal);
    caller.abort();
    await expect(aborted).rejects.toMatchObject({ retryable: false, message: "request aborted" });
    await expect(createGeminiLlm({ apiKey: "k", fetch: hang, timeoutMs: 10 }).structured(ask)).rejects.toMatchObject({
      retryable: true,
      message: "Gemini request timed out",
    });
  });

  it("streams text deltas with the effort as thinking level and no JSON config", async () => {
    const { fetchImpl, requests } = mockFetch(() => textStream(["Hel", "lo"]));
    const llm = createGeminiLlm({ apiKey: "k", fetch: fetchImpl });
    const chunks: string[] = [];
    for await (const c of llm.streamText({ purpose: "resource:recap", system: "s", content: [{ type: "text", text: "t" }], effort: "high", maxTokens: 50 })) {
      chunks.push(c);
    }
    expect(chunks).toEqual(["Hel", "lo"]);
    const config = requests[0]!.body.generationConfig as Record<string, unknown>;
    expect(config).toMatchObject({ maxOutputTokens: 50, thinkingConfig: { thinkingLevel: "HIGH" } });
    expect(config).not.toHaveProperty("responseMimeType");
    expect(config).not.toHaveProperty("responseJsonSchema");
  });

  it("reassembles SSE events split across network chunks", async () => {
    const event = `data: ${JSON.stringify(textChunk('{"answer":"split","n":4}', "STOP"))}\n\n`;
    const bytes = new TextEncoder().encode(event);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    });
    const { fetchImpl } = mockFetch(() => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    expect(await createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask)).toEqual({ answer: "split", n: 4 });
  });

  it("makes exactly one request per call (the pipeline owns retries)", async () => {
    const { fetchImpl, requests } = mockFetch(() => new Response("{}", { status: 500 }));
    await createGeminiLlm({ apiKey: "k", fetch: fetchImpl }).structured(ask).catch(() => undefined);
    expect(requests).toHaveLength(1);
  });
});
