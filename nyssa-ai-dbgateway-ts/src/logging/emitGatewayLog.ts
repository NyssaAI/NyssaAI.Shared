// Responsibility: Pino emission bridge for database boundary events with connection string redaction.
// Public interface:
// `-- emitGatewayLog(level, operation, details, error)

import { getLogger } from "@nyssa-ai/logging";
import { redactConnectionString } from "./redactConnectionString.js";

const gatewayPinoLogger = getLogger("nyssa_ai_dbgateway");

function redactErrorText(error: unknown): string | undefined {
  if (error === undefined || error === null) {
    return undefined;
  }
  if (error instanceof Error) {
    return redactConnectionString(error.stack ?? error.message);
  }
  return redactConnectionString(String(error));
}

/** Emit a database gateway diagnostic record to the process-wide Pino logger. */
export function emitGatewayLog(
  level: "debug" | "info" | "warn" | "error",
  operation: string,
  details?: Record<string, unknown>,
  error?: unknown
): void {
  try {
    const fields: Record<string, unknown> = { operation, ...(details ?? {}) };
    const safeError = redactErrorText(error);
    if (error !== undefined && error !== null) {
      fields["errorType"] = error instanceof Error ? error.name : typeof error;
      if (error instanceof Error) {
        fields["errorMessage"] = redactConnectionString(error.message);
      }
    }

    if (level === "info") {
      gatewayPinoLogger.info("Database operation {operation} ({outcome})", fields, operation);
    } else if (level === "warn") {
      gatewayPinoLogger.warn("Database operation {operation} degraded", fields, operation);
    } else if (level === "error") {
      gatewayPinoLogger.error("Database operation {operation} failed", safeError, fields, operation);
    } else {
      gatewayPinoLogger.debug("Database operation {operation} ({outcome})", fields, operation);
    }
  } catch {
    // TS-LOG: Sink failures never interrupt database operations
  }
}
