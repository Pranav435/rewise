/**
 * What the screens tell a student to say to park a question. Every example must be parked by the live detector
 * (src/core/doubt.ts); doubt-examples.test.ts checks it, so the copy cannot drift from how the app really works.
 */
export const DOUBT_EXAMPLES = [
  "I don't understand why the moon has phases",
  "I have a question: how do enzymes work?",
  "samajh nahi aaya ki parallel mein reciprocal kyun lete hain",
] as const;
