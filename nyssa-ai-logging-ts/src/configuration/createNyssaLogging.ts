// Responsibility: Factory function configuring Nyssa logging with standard error and optional JSON file.
// Public interface:
// `-- createNyssaLogging(filePath, minimumLevel, clock)

import type { Clock } from "../fileLogging/Clock.js";
import type { LogLevel } from "../LogLevel.js";
import { setActiveLoggingBuilder } from "../getLogger.js";
import { setOtelEnabled } from "../telemetry/startSpan.js";
import { LoggingBuilder } from "./LoggingBuilder.js";

export function createNyssaLogging(
  filePath?: string,
  minimumLevel: LogLevel = "Information",
  clock?: Clock
): LoggingBuilder {
  setOtelEnabled(false);
  const builder = new LoggingBuilder(minimumLevel, clock);
  builder.withStdErr(minimumLevel);
  if (filePath) {
    builder.addNyssaJsonFile(filePath, minimumLevel);
  }
  return setActiveLoggingBuilder(builder);
}

