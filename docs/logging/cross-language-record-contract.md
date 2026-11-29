# Cross-Language Logging Record Contract

The C#, TypeScript, and Python logging packages produce the same portable JSONL shape and map
records into the OpenTelemetry Logs data model. The packages do not select a vendor exporter;
applications configure an OpenTelemetry SDK/exporter or collector for their chosen backend.

## JSONL

- Each line is one compact UTF-8 JSON object, with no byte-order mark.
- Top-level keys appear in this order: `Timestamp`, `Level`, `Message`, `Module`, `Operation`,
  `Exception`, `AdditionalFields`.
- `Timestamp` is UTC RFC 3339 with exactly millisecond precision:
  `yyyy-MM-ddTHH:mm:ss.fffZ` (for example, `2026-11-29T15:52:27.629Z`).
- Record timestamps are generated from each package's injected clock. Implementations should use
  method names that state both UTC and millisecond semantics when formatting this persisted value.
- `AdditionalFields` preserves JSON-compatible values as JSON values, including nested objects and
  arrays. Datetime values are normalized to the same UTC millisecond format; date-only values keep
  the `yyyy-MM-dd` form. Non-finite numbers are written as strings so the output remains valid JSON.
- Runtime exception details may contain runtime-specific type and stack information; the nullable
  `Exception` field keeps the same position and string-or-null type in every implementation.

## OpenTelemetry Logs

- `body` is the original message template, preserving structured logging semantics.
- `severityText` is the Nyssa `Level`; `severityNumber` follows the OpenTelemetry severity mapping.
- `code.namespace` contains `Module`; `event.name` contains a non-empty `Operation`.
- Structured scalar fields retain their types. Nested objects, arrays, dates, and other values
  are represented as compact JSON or canonical timestamp strings so exporters receive portable
  OpenTelemetry attribute values. Exception messages (not stack traces) are emitted as
  `exception.message` when present.
- Trace and span identifiers belong to the OpenTelemetry record context; they are not duplicated as
  attributes by the bridge.
- The log event timestamp is normalized to UTC millisecond precision. It is captured by the
  telemetry provider independently, so it may differ slightly from JSONL `Timestamp`;
  `observedTimestamp` is the time the bridge observed/emitted the record.
- OpenTelemetry integration is opt-in through each logging component. Exporter selection,
  credentials, endpoint, and backend-specific settings remain application/collector concerns.
