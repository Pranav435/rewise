import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { EMPTY_LIBRARY } from "@shared/library";
import { DEVICE_OWNER } from "@shared/memory";
import type { SessionRecord } from "@shared/storage";
import { createIdbRepository } from "../storage/idb";
import { forgetAccountOnThisPhone } from "./local-data";

const session = (id: string, owner: string): SessionRecord => ({
  id,
  startedAt: 1,
  endedAt: 2,
  durationMs: 1000,
  level: "class-9",
  status: "analysed",
  gaps: [],
  material: null,
  doubtCount: 0,
  title: null,
  owner,
});
const memory = (id: string) => ({ id, kind: "told" as const, text: `Note ${id}`, source: "student" as const, sessionIds: [], seen: 1, createdAt: 1, updatedAt: 1 });

describe("forgetAccountOnThisPhone (sign-out on a shared phone)", () => {
  it("removes the account's sessions, conversations, memory and library from this phone, and nobody else's", async () => {
    const repo = createIdbRepository(new IDBFactory(), "forget" + Math.random());
    await repo.createSession(session("mine", "user:asha"));
    await repo.appendSegment("mine", { id: "s0", seq: 0, text: "Photosynthesis mein glucose banta hai", startMs: 0, endMs: 900 });
    await repo.saveConversation({ sessionId: "mine", owner: "user:asha", turns: [{ id: "t1", role: "student", text: "why?", at: 1 }], startedAt: 1, updatedAt: 1 });
    await repo.createSession(session("theirs", "user:ravi"));
    await repo.writeMemories("user:asha", { put: [memory("m1")], remove: [] });
    await repo.writeMemories("user:ravi", { put: [memory("m2")], remove: [] });
    await repo.saveLibrary("user:asha", { ...EMPTY_LIBRARY, names: { mine: "Before the test" }, updatedAt: 5 });

    await forgetAccountOnThisPhone(repo, "user:asha");

    expect(await repo.getSession("mine")).toBeNull();
    expect(await repo.getSegments("mine")).toEqual([]);
    expect(await repo.getConversation("mine")).toBeNull();
    expect(await repo.listMemories("user:asha")).toEqual([]);
    expect(await repo.getLibrary("user:asha")).toEqual(EMPTY_LIBRARY);
    expect(await repo.getSession("theirs")).not.toBeNull();
    expect(await repo.listMemories("user:ravi")).toHaveLength(1);
  });

  it("without an account there is nothing to take off", async () => {
    const repo = createIdbRepository(new IDBFactory(), "forget" + Math.random());
    await repo.createSession(session("guest", DEVICE_OWNER));
    await forgetAccountOnThisPhone(repo, DEVICE_OWNER);
    expect(await repo.getSession("guest")).not.toBeNull();
  });
});
