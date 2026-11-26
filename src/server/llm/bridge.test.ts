import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmError } from "@shared/llm";
import { checkBridgeHealth, createBridgeLlm } from "./bridge";

const Schema = z.object({ a: z.number() });
const base = { purpose: "outline", system: "s", content: [{ type: "text" as const, text: "t" }], effort: "low" as const, maxTokens: 9 };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("bridge client", () => {
  it("posts the protocol body and validates output", async () => {
    let seen: { url: string; body: Record<string, unknown> } | undefined;
    const llm = createBridgeLlm({
      baseUrl: "http://127.0.0.1:8788/",
      fetch: async (url, init) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> };
        return json({ output: { a: 1 } });
      },
    });
    const out = await llm.structured({ ...base, schema: Schema, jsonSchema: { type: "object" } });
    expect(out).toEqual({ a: 1 });
    expect(seen!.url).toBe("http://127.0.0.1:8788/structured");
    expect(Object.keys(seen!.body).sort()).toEqual(["content", "effort", "jsonSchema", "maxTokens", "purpose", "system"]);
  });

  it("maps bridge errors, honouring retryable", async () => {
    const make = (response: Response) =>
      createBridgeLlm({ baseUrl: "http://b", fetch: async () => response }).structured({ ...base, schema: Schema, jsonSchema: {} });
    await expect(make(json({ error: "rate", retryable: true }, 429))).rejects.toMatchObject({ message: "rate", retryable: true });
    await expect(make(json({ error: "bad", retryable: false }, 400))).rejects.toMatchObject({ retryable: false });
    await expect(make(new Response("boom", { status: 502 }))).rejects.toMatchObject({ retryable: true });
    await expect(make(json({ output: { a: "x" } }))).rejects.toBeInstanceOf(LlmError);
  });

  it("treats an unreachable bridge as retryable", async () => {
    const llm = createBridgeLlm({
      baseUrl: "http://b",
      fetch: async () => {
        throw new TypeError("refused");
      },
    });
    await expect(llm.structured({ ...base, schema: Schema, jsonSchema: {} })).rejects.toMatchObject({ retryable: true });
  });

  it("streams text chunks", async () => {
    const encoder = new TextEncoder();
    const llm = createBridgeLlm({
      baseUrl: "http://b",
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode("Hel"));
              c.enqueue(encoder.encode("lo"));
              c.close();
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    });
    let text = "";
    for await (const c of llm.streamText(base)) text += c;
    expect(text).toBe("Hello");
  });

  it("health check", async () => {
    expect(await checkBridgeHealth("http://b", async () => json({ ok: true }))).toBe(true);
    expect(await checkBridgeHealth("http://b", async () => json({ ok: false }))).toBe(false);
    expect(await checkBridgeHealth("http://b", async () => { throw new Error("x"); })).toBe(false);
  });

  it("cancels the response body when the consumer stops early", async () => {
    let cancelled = false;
    const llm = createBridgeLlm({
      baseUrl: "http://b",
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new TextEncoder().encode("x"));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    });
    for await (const c of llm.streamText(base)) {
      expect(c).toBe("x");
      break;
    }
    expect(cancelled).toBe(true);
  });
});
