// Responsibility: Bridge Nyssa LogRecord events into the OpenTelemetry Logs API with trace correlation.
// Public interface:
// `-- OtelLogBridge
//     +-- dispose()
//     +-- emit(record)
//     `-- new(minimumLevel, loggerProvider)

import { context, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { logs, SeverityNumber, type LoggerProvider as OtelLoggerProvider } from "@opentelemetry/api-logs";
import { isLogLevelEnabled, parseLogLevel, type LogLevel } from "../LogLevel.js";
import { formatUtcTimestampMilliseconds } from "../fileLogging/formatUtcTimestampMilliseconds.js";
import type { LogRecord } from "../fileLogging/LogRecord.js";
import { sanitizeJsonValue } from "../fileLogging/sanitizeJsonValue.js";
import { getActiveSpan } from "./startSpan.js";

const OTEL_SEVERITY_MAP: Readonly<Record<LogLevel, SeverityNumber>> = {
  Trace: SeverityNumber.TRACE,
  Debug: SeverityNumber.DEBUG,
  Information: SeverityNumber.INFO,
  Warning: SeverityNumber.WARN,
  Error: SeverityNumber.ERROR,
  Critical: SeverityNumber.FATAL,
  None: SeverityNumber.UNSPECIFIED
};

const TRACE_CONTEXT_KEYS = new Set(["TraceId", "SpanId", "ParentSpanId"]);

function coerceOtelAttr(value: unknown): string | number | boolean {
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (value instanceof Date) {
    return formatUtcTimestampMilliseconds(value);
  }
  if (value instanceof Error) {
    return value.stack ?? value.message;
  }
  if (typeof value === "object" && value !== null) {
    return JSON.stringify(sanitizeJsonValue(value)) ?? String(value);
  }
  return String(value);
}

/**
 * Bridges Nyssa structured log records into the OpenTelemetry `LoggerProvider`.
 */
export class OtelLogBridge {
  private readonly minimumLevel: LogLevel;
  private readonly customProvider: OtelLoggerProvider | undefined;

  public constructor(minimumLevel: LogLevel = "Information", loggerProvider?: OtelLoggerProvider) {
    this.minimumLevel = minimumLevel;
    this.customProvider = loggerProvider;
  }

  /** Forward a Nyssa LogRecord into the OpenTelemetry logs pipeline. */
  public emit(record: LogRecord): void {
    const level = parseLogLevel(record.Level);
    if (!isLogLevelEnabled(level, this.minimumLevel)) {
      return;
    }

    try {
      const provider = this.customProvider ?? logs.getLoggerProvider();
      const otelLogger = provider.getLogger(record.Module || "nyssa-ai-logging");

      const attributes: Record<string, string | number | boolean> = {
        "code.namespace": record.Module
      };
      if (record.Operation) {
        attributes["event.name"] = record.Operation;
      }
      if (record.Exception) {
        attributes["exception.message"] = record.ExceptionMessage ?? record.Exception;
      }
      for (const [key, value] of Object.entries(record.AdditionalFields)) {
        if (!TRACE_CONTEXT_KEYS.has(key) && value !== null && value !== undefined) {
          attributes[key] = coerceOtelAttr(value);
        }
      }

      let recordContext = context.active();
      if (!trace.getSpanContext(recordContext)) {
        const rawTraceId = record.AdditionalFields["TraceId"];
        const rawSpanId = record.AdditionalFields["SpanId"];
        const activeSpan = getActiveSpan();
        const traceId =
          typeof rawTraceId === "string" && rawTraceId.length === 32
            ? rawTraceId
            : activeSpan?.traceId ?? "";
        const spanId =
          typeof rawSpanId === "string" && rawSpanId.length === 16
            ? rawSpanId
            : activeSpan?.spanId ?? "";
        if (traceId.length === 32 && spanId.length === 16) {
          recordContext = trace.setSpanContext(
            recordContext === ROOT_CONTEXT ? ROOT_CONTEXT : recordContext,
            {
              traceId,
              spanId,
              traceFlags: TraceFlags.SAMPLED
            }
          );
        }
      }

      const timestamp = Date.parse(record.Timestamp);
      otelLogger.emit({
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        observedTimestamp: Date.now(),
        severityNumber: OTEL_SEVERITY_MAP[level] ?? SeverityNumber.INFO,
        severityText: record.Level,
        body: record.MessageTemplate ?? record.Message,
        attributes,
        context: recordContext
      });
    } catch {
      // Sink containment: OpenTelemetry failures never interrupt callers
    }
  }

  /** Dispose the bridge (no-op as OpenTelemetry SDK lifecycle is owned by the host). */
  public dispose(): void {
    // Host owns OTel SDK shutdown
  }
}
