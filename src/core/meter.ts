import type { Band } from "@shared/report";
import {
  BAND_CUTOFFS,
  IMPORTANCE_WEIGHT,
  VERDICT_CREDIT,
  WRONG_CORE_BAND_CAP,
  type ComputeMeter,
} from "@shared/meter";

const EPSILON = 1e-9;

const bandFor = (meter: number): Band => {
  if (meter >= BAND_CUTOFFS[2] - EPSILON) return 3;
  if (meter >= BAND_CUTOFFS[1] - EPSILON) return 2;
  if (meter >= BAND_CUTOFFS[0] - EPSILON) return 1;
  return 0;
};

export const computeMeter: ComputeMeter = (keyPoints) => {
  let weightSum = 0;
  let earned = 0;
  let coreWrong = false;
  for (const kp of keyPoints) {
    const weight = IMPORTANCE_WEIGHT[kp.importance];
    weightSum += weight;
    earned += weight * VERDICT_CREDIT[kp.verdict];
    if (kp.importance === "core" && kp.verdict === "wrong") coreWrong = true;
  }
  if (weightSum === 0) return { meter: 0, band: 0 };
  const raw = earned / weightSum;
  const band = bandFor(raw);
  return {
    meter: Math.round(raw * 10_000) / 10_000,
    band: coreWrong && band > WRONG_CORE_BAND_CAP ? WRONG_CORE_BAND_CAP : band,
  };
};
