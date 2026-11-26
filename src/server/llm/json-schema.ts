/**
 * JSON Schema for structured outputs, derived from a zod schema.
 * Anthropic structured outputs reject numeric and string constraints (minimum, maxLength, ...) and
 * need `additionalProperties: false` on objects; zod already emits the latter. We strip the
 * rest and the `$schema` marker, and the caller still validates the parsed output with zod.
 * Source: claude-api skill, shared/tool-use-concepts.md -> Structured Outputs -> JSON Schema Limitations.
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
