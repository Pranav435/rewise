/**
 * JSON Schema for structured outputs, derived from a zod schema.
 * The schema goes into the model's system prompt (workers-ai.ts), so it is kept to the plain shape: type,
 * properties, required, additionalProperties, enum, items, description. We strip `$schema` and the numeric,
 * string and array bounds (minimum, maxLength, minItems, ...); the caller still validates the output with zod,
 * which enforces them. `default` goes too: it comes from a `.catch` fallback, which is for validation, not an
 * answer to suggest to the model.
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
  "default",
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
