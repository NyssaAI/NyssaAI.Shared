// Responsibility: Structured log record matching the canonical Nyssa JSON format.
// Public interface:
// `-- LogRecord
//     +-- AdditionalFields
//     +-- Exception
//     +-- ExceptionMessage
//     +-- Level
//     +-- Message
//     +-- MessageTemplate
//     +-- Module
//     +-- Operation
//     `-- Timestamp

export interface LogRecord {
  readonly Timestamp: string;
  readonly Level: string;
  readonly Message: string;
  readonly Module: string;
  readonly Operation: string;
  readonly Exception: string | null;
  readonly AdditionalFields: Readonly<Record<string, unknown>>;
  readonly ExceptionMessage?: string | null;
  readonly MessageTemplate?: string;
}
