/** Student level (decision 8: one-time class picker). Owned by the orchestrator. */
import { z } from "zod";

export const LEVELS = [
  "class-6",
  "class-7",
  "class-8",
  "class-9",
  "class-10",
  "class-11",
  "class-12",
  "college",
] as const;
export const LevelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof LevelSchema>;

export const LEVEL_LABELS: Readonly<Record<Level, string>> = {
  "class-6": "Class 6",
  "class-7": "Class 7",
  "class-8": "Class 8",
  "class-9": "Class 9",
  "class-10": "Class 10",
  "class-11": "Class 11",
  "class-12": "Class 12",
  college: "College",
};

export const DEFAULT_LEVEL: Level = "class-10";
