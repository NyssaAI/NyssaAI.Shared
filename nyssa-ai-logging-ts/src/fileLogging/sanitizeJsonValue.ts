// Responsibility: Normalize values that must remain valid JSON across logging destinations.
// Public interface:
// +-- sanitizeJsonFields(fields)
// `-- sanitizeJsonValue(value)

import { formatUtcTimestampMilliseconds } from "./formatUtcTimestampMilliseconds.js";

export function sanitizeJsonValue(value: unknown): unknown {
  const ancestors = new WeakSet<object>();

  const sanitize = (current: unknown): unknown => {
    if (current === null || current === undefined) {
      return null;
    }
    if (typeof current === "string" || typeof current === "boolean") {
      return current;
    }
    if (typeof current === "number") {
      return Number.isFinite(current) ? current : String(current);
    }
    if (typeof current === "bigint") {
      return current.toString();
    }
    if (current instanceof Date) {
      return Number.isNaN(current.getTime())
        ? String(current)
        : formatUtcTimestampMilliseconds(current);
    }
    if (current instanceof Error) {
      return current.stack ?? current.message;
    }
    if (typeof current === "object") {
      if (ancestors.has(current)) {
        return String(current);
      }

      ancestors.add(current);
      try {
        if (Array.isArray(current)) {
          return current.map(sanitize);
        }

        const sanitized: Record<string, unknown> = {};
        for (const [key, nestedValue] of Object.entries(current)) {
          if (nestedValue !== undefined) {
            sanitized[key] = sanitize(nestedValue);
          }
        }
        return sanitized;
      } catch {
        return String(current);
      } finally {
        ancestors.delete(current);
      }
    }
    return String(current);
  };

  return sanitize(value);
}

export function sanitizeJsonFields(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      sanitized[key] = sanitizeJsonValue(value);
    }
  }
  return sanitized;
}
