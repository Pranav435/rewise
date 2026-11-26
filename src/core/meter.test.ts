import { describe, expect, it } from "vitest";
import type { Importance, Verdict } from "@shared/report";
import { computeMeter } from "./meter";

const kp = (importance: Importance, verdict: Verdict) => ({ importance, verdict });
const many = (n: number, importance: Importance, verdict: Verdict) =>
  Array.from({ length: n }, () => kp(importance, verdict));

describe("computeMeter", () => {
  it("fixture 1 (core solid, core missed, supporting wrong) is 0.4 exactly, band 1", () => {
    const r = computeMeter([kp("core", "solid"), kp("core", "missed"), kp("supporting", "wrong")]);
    expect(r).toEqual({ meter: 0.4, band: 1 });
  });

  it("all solid is meter 1, band 3", () => {
    expect(computeMeter([kp("core", "solid"), kp("supporting", "solid")])).toEqual({ meter: 1, band: 3 });
  });

  it("no key points is meter 0, band 0", () => {
    expect(computeMeter([])).toEqual({ meter: 0, band: 0 });
  });

  it("partial earns half credit", () => {
    expect(computeMeter([kp("supporting", "partial")]).meter).toBe(0.5);
  });

  it("a wrong core key point keeps meter below 1", () => {
    const r = computeMeter([...many(10, "supporting", "solid"), kp("core", "wrong")]);
    expect(r.meter).toBeCloseTo(10 / 12, 4);
    expect(r.band).toBe(2);
  });

  it("a wrong core key point caps the band at 2 even when the meter is at least 0.9", () => {
    const r = computeMeter([...many(20, "supporting", "solid"), kp("core", "wrong")]);
    expect(r.meter).toBeGreaterThanOrEqual(0.9);
    expect(r.band).toBe(2);
  });

  it("a wrong supporting key point does not cap the band", () => {
    const r = computeMeter([...many(4, "core", "solid"), ...many(20, "supporting", "solid"), kp("supporting", "wrong")]);
    expect(r.meter).toBeGreaterThanOrEqual(0.9);
    expect(r.band).toBe(3);
  });

  it("meter exactly 0.4 lands in band 1", () => {
    expect(computeMeter([kp("core", "solid"), kp("core", "missed"), kp("supporting", "missed")])).toEqual({ meter: 0.4, band: 1 });
  });

  it("meter exactly 0.7 lands in band 2", () => {
    const r = computeMeter([...many(3, "core", "solid"), kp("supporting", "solid"), ...many(3, "supporting", "missed")]);
    expect(r).toEqual({ meter: 0.7, band: 2 });
  });

  it("meter exactly 0.9 lands in band 3", () => {
    const r = computeMeter([...many(4, "core", "solid"), ...many(2, "supporting", "partial")]);
    expect(r).toEqual({ meter: 0.9, band: 3 });
  });

  it("just under a cutoff stays in the lower band", () => {
    const r = computeMeter([...many(39, "supporting", "solid"), ...many(61, "supporting", "missed")]);
    expect(r.meter).toBe(0.39);
    expect(r.band).toBe(0);
  });

  it("rounds the meter to 4 decimals", () => {
    expect(computeMeter([kp("supporting", "solid"), kp("supporting", "missed"), kp("supporting", "missed")]).meter).toBe(0.3333);
  });
});
