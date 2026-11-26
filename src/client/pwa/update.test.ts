import { expect, it, vi } from "vitest";
import { createUpdateStore } from "./update";

it("starts not ready, becomes ready once, and applies only on request", async () => {
  const store = createUpdateStore();
  const listener = vi.fn();
  store.subscribe(listener);
  const apply = vi.fn(async () => {});
  expect(store.getSnapshot()).toBe(false);
  await store.apply();
  expect(apply).not.toHaveBeenCalled();

  store.markReady(apply);
  store.markReady(apply);
  expect(store.getSnapshot()).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled(); // never reloads by itself

  await store.apply();
  expect(apply).toHaveBeenCalledTimes(1);
});
