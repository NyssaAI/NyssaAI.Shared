---
id: F-302
phase: 3
status: complete
---

# F-302 Cross-Language OpenTelemetry Spans & Opt-In Log Bridge

## Summary

Provides a unified cross-language tracing span API (`NyssaTelemetry` / `startSpan` / `SpanScope`), active-span log enrichment (`enrichWithActiveSpan`), and an opt-in OpenTelemetry log bridge (`withOtel`, `OtelLogBridge`, `create_otel_handler`, `NyssaOtelLogRecordProcessor`) that is **off by default** and maps records to the canonical OpenTelemetry Logs data model per [Cross-Language Logging Record Contract](../../cross-language-record-contract.md).

## User Need

Applications operating in distributed environments need consistent tracing spans and OpenTelemetry log export across .NET, TypeScript/Node.js, and Python without incurring OpenTelemetry overhead or emitting telemetry when an application has not explicitly opted in, and without coupling the shared logging libraries to any specific vendor exporter.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented unit and contract coverage lives in `LoggingInstallationTests.cs`, `LoggingInstallation.test.ts`, `OtelLogBridge.test.ts`, `JsonlContract.test.ts`, `test_logging_installation.py`, `test_otel_log_mapping.py`, and `test_jsonl_contract.py`.

## Scope

- Cross-language span lifecycle API: `NyssaTelemetry` / `SpanScope` (C#), `startSpan` / `SpanScope` (TypeScript and Python), plus active-span log enrichment (`enrichWithActiveSpan`).
- **Off-by-default OpenTelemetry gating**: OpenTelemetry bridging and span recording remain inactive unless explicitly enabled by the host application (`withOtel()` / `AddOpenTelemetry()`); in TypeScript, `isOtelEnabled()` / `setOtelEnabled()` and `SpanScope.isRecording` enforce no-op behavior when OTel is not enabled.
- Opt-in OpenTelemetry log bridges: `NyssaOtelLogRecordProcessor` (C#), `OtelLogBridge` (TypeScript), and `create_otel_handler` (Python).
- Canonical OpenTelemetry Logs data-model mapping per [Cross-Language Logging Record Contract](../../cross-language-record-contract.md):
  - `body`: original message template preserving structured logging semantics.
  - `severityText` / `severityNumber`: Nyssa `Level` mapped to OpenTelemetry severity numbers.
  - `code.namespace`: `Module`; `event.name`: non-empty `Operation`.
  - `exception.message`: exception message only (never stack traces) when an exception is present.
  - Structured attributes: scalars retain native types; nested objects, arrays, and dates serialize as compact JSON or canonical timestamp strings.
  - Trace and span identifiers remain on the OpenTelemetry record context and are not duplicated as attributes.
  - `timestamp` matches JSONL `Timestamp` while `observedTimestamp` reflects bridge observation time.

## Out of Scope

- Selecting, bundling, or configuring vendor-specific OpenTelemetry exporters, endpoints, or credentials (owned by the host application or collector).
- Local JSONL file serialization and rotation (owned by `F-102` and `F-201`).

## Inputs

- Explicit opt-in builder call (`withOtel()` / `AddOpenTelemetry()`), span names and attributes, and structured log records emitted via `ILogger<T>`, `getLogger()`, or `logging.getLogger()`.

## Outputs

- OpenTelemetry spans (`SpanScope`) when enabled, or zero-overhead no-op spans (`isRecording === false`) when disabled.
- OpenTelemetry Logs data-model records forwarded to the host-configured OpenTelemetry SDK/exporter.

## Acceptance

- Without calling `withOtel()` / enabling OpenTelemetry, `isOtelEnabled()` is `false`, `startSpan` returns a non-recording no-op `SpanScope`, and no OpenTelemetry log records are emitted.
- When enabled, C#, TypeScript, and Python produce identical OpenTelemetry Logs attribute mappings (`code.namespace`, `event.name`, `exception.message`, scalar/compact-JSON attributes, context-only trace/span IDs) per `cross-language-record-contract.md`.
- Unit and contract tests pass across `.NET`, `TypeScript/Node.js`, and `Python`.

## Dependencies

- [F-101](../../features/f-101/feature.md)
- [F-102](../../features/f-102/feature.md)
- [F-301](../../features/f-301/feature.md)
