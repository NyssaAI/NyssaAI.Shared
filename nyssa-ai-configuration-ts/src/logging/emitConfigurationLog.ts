// Responsibility: Operational emission bridge forwarding configuration records to @nyssa-ai/logging with sink containment.
// Public interface:
// `-- emitConfigurationLog(record)

import { getLogger } from "@nyssa-ai/logging";
import type { LogRecord } from "./LogRecord.js";

const configurationPinoLogger = getLogger("nyssa_ai_configuration");

/**
 * Emit a structured configuration operational record to the process-wide `@nyssa-ai/logging`
 * category logger (`nyssa_ai_configuration`).
 */
export function emitConfigurationLog(record: LogRecord): void {
  try {
    const fields: Record<string, unknown> = { ...record };
    if (record.level === "error") {
      configurationPinoLogger.error(
        "Configuration {operation} failed ({event})",
        record.error,
        fields,
        record.operation
      );
    } else if (record.level === "warn") {
      configurationPinoLogger.warn(
        "Configuration {operation} degraded ({event})",
        fields,
        record.operation
      );
    } else if (record.level === "debug") {
      configurationPinoLogger.debug(
        "Configuration {operation} ({event})",
        fields,
        record.operation
      );
    } else {
      configurationPinoLogger.info(
        "Configuration {operation} completed ({event})",
        fields,
        record.operation
      );
    }
  } catch {
    // Sink containment
  }
}
