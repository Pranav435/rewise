import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountError, accountApi } from "./api";

/** A fetch that never answers until its signal aborts, as on a connection that stalls instead of failing. */
const stalled: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("account requests", () => {
  it("a stalled read gives up after 10 s as too slow, so launch never waits on it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(stalled));
    const outcome = accountApi.getLibrary().then(
      () => "answered",
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(9_900);
    let settled = false;
    void outcome.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const error = await outcome;
    expect(error).toBeInstanceOf(AccountError);
    expect(error).toMatchObject({ code: "timeout", status: 0 });
  });

  it("the syllabus's first read may take a minute", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(stalled));
    let settled = false;
    const outcome = accountApi.syllabus("cbse", "class-10").catch((e: unknown) => e);
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await outcome).toMatchObject({ code: "timeout" });
  });

  it("no network is offline, and a server error carries its message and code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(accountApi.getMemory()).rejects.toMatchObject({ code: "offline", status: 0 });

    const body = { error: "unauthorized", message: "Sign in again.", retryable: false };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 401 })));
    await expect(accountApi.getMemory()).rejects.toMatchObject({ code: "unauthorized", status: 401, message: "Sign in again." });
  });
});
