/**
 * JSON Schema for structured outputs, derived from a zod schema.
 * Gemini's responseJsonSchema ignores string and object size constraints (minLength, maxLength,
 * minProperties, uniqueItems, ...) and its docs say nothing about `$schema`. We strip those and the
 * numeric and array bounds so the schema sent is the plain shape (type, properties, required,
 * additionalProperties, enum, items, description); the caller still validates the output with zod.
 * Source: aistudio.google.com/docs/structured-output, read 2026-11-29.
 */
import { z } from "zod";

const UNSUPPORTED_KEYS = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);

export function sanitiseJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitiseJsonSchema);
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (UNSUPPORTED_KEYS.has(key)) continue;
      out[key] = sanitiseJsonSchema(value);
    }
    return out;
  }
  return node;
}

export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return sanitiseJsonSchema(z.toJSONSchema(schema)) as Record<string, unknown>;
}
