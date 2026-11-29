import { describe, expect, test } from "vitest";
import { AZURE_OUTPUT_FORMAT, VoiceError, buildSsml, isAzureRegion, synthesize, voiceFor } from "./azure";

describe("voices and SSML", () => {
  test("Hinglish is read by the bilingual Hindi voice, English by the Indian English one, anything else in English", () => {
    expect(voiceFor("hi")).toEqual({ locale: "hi-IN", name: "hi-IN-KavyaNeural" });
    expect(voiceFor("en")).toEqual({ locale: "en-IN", name: "en-IN-KavyaNeural" });
    expect(voiceFor("xx")).toEqual(voiceFor("en"));
  });

  test("escapes the text and pauses between paragraphs", () => {
    const ssml = buildSsml(voiceFor("hi"), [["A < B & \"C\".", "दो."], ["तीन."]]);
    expect(ssml).toBe(
      '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="hi-IN"><voice name="hi-IN-KavyaNeural">A &lt; B &amp; &quot;C&quot;. दो. <break time="450ms"/> तीन.</voice></speak>',
    );
  });

  test("region names", () => {
    expect(isAzureRegion("centralindia")).toBe(true);
    expect(isAzureRegion("evil.example.com/x")).toBe(false);
  });
});

describe("synthesize", () => {
  const config = { key: "az-key", region: "centralindia" };

  test("posts SSML with the key and output format, and returns the audio", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      seen.push({ url: String(url), init: init! });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } });
    };
    const audio = await synthesize(config, "hi", [["है."]], fetcher);
    expect(new Uint8Array(audio)).toEqual(new Uint8Array([1, 2, 3]));
    expect(seen[0]!.url).toBe("https://centralindia.tts.speech.microsoft.com/cognitiveservices/v1");
    const headers = seen[0]!.init.headers as Record<string, string>;
    expect(headers["Ocp-Apim-Subscription-Key"]).toBe("az-key");
    expect(headers["X-Microsoft-OutputFormat"]).toBe(AZURE_OUTPUT_FORMAT);
    expect(headers["Content-Type"]).toBe("application/ssml+xml");
    expect(String(seen[0]!.init.body)).toContain("hi-IN-KavyaNeural");
  });

  test("retries a 429 once, then gives up with the status", async () => {
    let calls = 0;
    const busy: typeof fetch = async () => (calls++, new Response("busy", { status: 429 }));
    await expect(synthesize(config, "en", [["Hi."]], busy, undefined, 0)).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(2);

    calls = 0;
    const flaky: typeof fetch = async () => (calls++ === 0 ? new Response("busy", { status: 429 }) : new Response(new Uint8Array([9])));
    expect(new Uint8Array(await synthesize(config, "en", [["Hi."]], flaky, undefined, 0))).toEqual(new Uint8Array([9]));
  });

  test("other failures are not retried", async () => {
    let calls = 0;
    const denied: typeof fetch = async () => (calls++, new Response("no", { status: 401 }));
    const error = await synthesize(config, "en", [["Hi."]], denied).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VoiceError);
    expect((error as VoiceError).status).toBe(401);
    expect(calls).toBe(1);
    const offline: typeof fetch = async () => {
      throw new TypeError("network");
    };
    await expect(synthesize(config, "en", [["Hi."]], offline)).rejects.toMatchObject({ status: 0 });
  });
});
