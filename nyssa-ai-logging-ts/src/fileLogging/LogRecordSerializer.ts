// Responsibility: Serialize a LogRecord to a single UTF-8 JSON line matching canonical schema.
// Public interface:
// `-- LogRecordSerializer
//     `-- serialize(record)

import type { LogRecord } from "./LogRecord.js";
import { sanitizeJsonValue } from "./sanitizeJsonValue.js";

export class LogRecordSerializer {
  public static serialize(record: LogRecord): string {
    const sanitizedFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record.AdditionalFields)) {
      sanitizedFields[key] = sanitizeJsonValue(value);
    }

    const payload = {
      Timestamp: record.Timestamp,
      Level: record.Level,
      Message: record.Message,
      Module: record.Module,
      Operation: record.Operation,
      Exception: record.Exception,
      AdditionalFields: sanitizedFields
    };

    return JSON.stringify(payload);
  }
}
