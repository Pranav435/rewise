import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { LlmError, type LlmClient } from "../src/shared/llm";
import { createBridgeServer } from "./bridge";

const llm: LlmClient = {
  kind: "fake",
  async structured(req) {
    if (req.purpose === "boom") throw new LlmError("busy", true);
    return { echoed: req.purpose } as never;
  },
  async *streamText() {
    yield "he";
    yield "llo";
  },
};
const servers: ReturnType<typeof createBridgeServer>[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));
async function start(): Promise<string> {
  const s = createBridgeServer(llm);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const body = (o: object) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ system: "s", content: [{ type: "text", text: "t" }], effort: "low", maxTokens: 5, jsonSchema: {}, ...o }) });

describe("bridge", () => {
  it("serves health, structured, text and errors", async () => {
    const url = await start();
    expect(await (await fetch(`${url}/health`)).json()).toEqual({ ok: true, via: "claude-cli" });
    expect(await (await fetch(`${url}/structured`, body({ purpose: "p" }))).json()).toEqual({ output: { echoed: "p" } });
    const text = await fetch(`${url}/text`, body({}));
    expect(text.headers.get("content-type")).toContain("text/plain");
    expect(await text.text()).toBe("hello");
    const err = await fetch(`${url}/structured`, body({ purpose: "boom" }));
    expect(err.status).toBe(503);
    expect(await err.json()).toEqual({ error: "busy", retryable: true });
    expect((await fetch(`${url}/structured`, { method: "POST", body: "{" })).status).toBe(400);
    expect((await fetch(`${url}/nope`)).status).toBe(404);
  });
});
