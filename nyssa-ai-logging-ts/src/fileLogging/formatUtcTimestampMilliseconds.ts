// Responsibility: Format dates as canonical UTC timestamps with millisecond precision.
// Public interface:
// `-- formatUtcTimestampMilliseconds(timestamp)

/** Format a date as UTC RFC 3339 with exactly three fractional digits and a `Z` suffix. */
export function formatUtcTimestampMilliseconds(timestamp: Date): string {
  return timestamp.toISOString();
}
