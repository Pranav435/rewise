/**
 * Meter rule constants (prompt.md §6). Owned by the orchestrator.
 * The implementation is `computeMeter` in src/core/meter.ts (pure, TDD).
 *
 * meter = Σ(weight × credit) / Σ(weight); 0 when there are no key points.
 * band  = meter >= 0.9 → 3, >= 0.7 → 2, >= 0.4 → 1, else 0.
 * A `wrong` verdict on any core key point caps the band at 2 (one below the top).
 * The model never produces a number.
 */
import type { Band, Importance, KeyPoint, Verdict } from "./report";

export const IMPORTANCE_WEIGHT: Readonly<Record<Importance, number>> = { core: 2, supporting: 1 };
export const VERDICT_CREDIT: Readonly<Record<Verdict, number>> = { solid: 1, partial: 0.5, missed: 0, wrong: 0 };

/** Lower bound (inclusive) of bands 1, 2 and 3. */
export const BAND_CUTOFFS = [0.4, 0.7, 0.9] as const;
export const WRONG_CORE_BAND_CAP: Band = 2;

/** Decision 9: four named bands, fill bar, no number. Band name is always real text. */
export const BAND_NAMES: Readonly<Record<Band, string>> = {
  0: "Starting out",
  1: "Getting there",
  2: "Strong",
  3: "Exam ready",
};

export interface MeterResult {
  meter: number;
  band: Band;
}

export type ComputeMeter = (keyPoints: readonly Pick<KeyPoint, "importance" | "verdict">[]) => MeterResult;
