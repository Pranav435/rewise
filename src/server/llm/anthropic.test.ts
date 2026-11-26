import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ANALYSIS_MODEL } from "@shared/config";
import { LlmError } from "@shared/llm";
import { createAnthropicLlm, FALLBACK_BETA } from "./anthropic";
import { toJsonSchema } from "./json-schema";

const sse = (events: Array<Record<string, unknown>>): Response =>
  new Response(events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

function textStream(parts: string[], stopReason = "end_turn"): Response {
  return sse([
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: ANALYSIS_MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...parts.map((text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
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

describe("anthropic adapter", () => {
  it("sends model, thinking, effort, json_schema format and fallbacks; parses the streamed JSON", async () => {
    const { fetchImpl, requests } = mockFetch(() => textStream(['{"answer":', '"hi","n":2}']));
    const llm = createAnthropicLlm({ apiKey: "test-key", fetch: fetchImpl, maxRetries: 0 });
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
      effort: "low",
      maxTokens: 1234,
    });
    expect(out).toEqual({ answer: "hi", n: 2 });

    const { url, body, headers } = requests[0]!;
    expect(url).toContain("/v1/messages");
    expect(headers.get("anthropic-beta")).toContain(FALLBACK_BETA);
    expect(body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 1234,
      stream: true,
      thinking: { type: "adaptive" },
      fallbacks: "default",
      system: "SYS",
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    const schema = (body.output_config as { format: { schema: Record<string, unknown> } }).format.schema;
    expect(schema).toMatchObject({ type: "object", additionalProperties: false, required: ["answer", "n"] });
    expect(JSON.stringify(schema)).not.toMatch(/minimum|\$schema/);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("budget_tokens");
    const blocks = (body.messages as Array<{ content: unknown[] }>)[0]!.content;
    expect(blocks).toEqual([
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "QUJD" } },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "REVG" } },
      { type: "text", text: "hello" },
    ]);
  });

  it("rejects output that fails the schema as a retryable LlmError", async () => {
    const { fetchImpl } = mockFetch(() => textStream(['{"answer":"x"}']));
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl, maxRetries: 0 });
    await expect(
      llm.structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 }),
    ).rejects.toMatchObject({ name: "LlmError", retryable: true });
  });

  it("treats a refusal as a non-retryable failure", async () => {
    const { fetchImpl } = mockFetch(() => textStream(["{}"], "refusal"));
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl, maxRetries: 0 });
    await expect(
      llm.structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 }),
    ).rejects.toMatchObject({ retryable: false });
  });

  it.each([
    [429, true],
    [529, true],
    [500, true],
    [400, false],
    [401, false],
  ])("maps HTTP %i to retryable=%s", async (status, retryable) => {
    const { fetchImpl } = mockFetch(
      () =>
        new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "x" } }), {
          status,
          headers: { "content-type": "application/json", "x-should-retry": "false" },
        }),
    );
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl, maxRetries: 0 });
    const error = await llm
      .structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).retryable).toBe(retryable);
  });

  it("maps a connection failure to a retryable error", async () => {
    const llm = createAnthropicLlm({
      apiKey: "k",
      maxRetries: 0,
      fetch: async () => {
        throw new TypeError("network down");
      },
    });
    await expect(
      llm.structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 }),
    ).rejects.toMatchObject({ retryable: true });
  });

  it("streams text deltas", async () => {
    const { fetchImpl, requests } = mockFetch(() => textStream(["Hel", "lo"]));
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl, maxRetries: 0 });
    const chunks: string[] = [];
    for await (const c of llm.streamText({ purpose: "resource:recap", system: "s", content: [{ type: "text", text: "t" }], effort: "medium", maxTokens: 50 })) {
      chunks.push(c);
    }
    expect(chunks).toEqual(["Hel", "lo"]);
    expect(requests[0]!.body).toMatchObject({ output_config: { effort: "medium" }, thinking: { type: "adaptive" } });
    expect(requests[0]!.body.output_config).not.toHaveProperty("format");
  });

  it("does not stack SDK retries on top of the pipeline's: a 500 is one request", async () => {
    const { fetchImpl, requests } = mockFetch(() => new Response("{}", { status: 500, headers: { "content-type": "application/json" } }));
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl });
    await llm.structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 }).catch(() => undefined);
    expect(requests).toHaveLength(1);
  });

  it("reads only the text after the last fallback marker", async () => {
    const { fetchImpl } = mockFetch(() =>
      sse([
        { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: ANALYSIS_MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: '{"answer":"part' } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "fallback", from: { model: "a" }, to: { model: "b" }, trigger: { type: "refusal", category: null } } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: '{"answer":"ok","n":3}' } },
        { type: "content_block_stop", index: 2 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]),
    );
    const llm = createAnthropicLlm({ apiKey: "k", fetch: fetchImpl });
    const out = await llm.structured({ purpose: "p", system: "s", content: [], schema: Schema, jsonSchema: {}, effort: "low", maxTokens: 10 });
    expect(out).toEqual({ answer: "ok", n: 3 });
  });
});
