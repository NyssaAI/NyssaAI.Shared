---
id: F-301
phase: 3
status: complete
---

# F-301 Multi-Language Parity & Zero-Ceremony Ambient Logging

## Summary

Delivers full logging parity in Python (`nyssa-ai-logging` via stdlib `logging.getLogger` handlers) and TypeScript (`@nyssa-ai/logging` via an ambient `getLogger(category)` registry requiring no constructor injection) alongside .NET (`NyssaAI.Logging` `ILogger<T>`), with unified one-call bootstrap (`configureNyssaLogging` / `configure_nyssa_logging` / `AddNyssaLogging`), per-package minimum level filtering (`setPackageLevel` / `set_package_level`), and zero-constructor-injection adoption in sibling libraries (`configuration`, `dbgateway`) including connection-string redaction.

## User Need

Developers across .NET, TypeScript/Node.js, and Python need identical logging behavior and minimal setup ceremony — especially in TypeScript and Python where library and application modules should obtain loggers via ambient `getLogger(...)` / `logging.getLogger(...)` without threading logger dependencies through every constructor.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented unit and tutorial coverage lives in `LoggingInstallationTests.cs`, `LoggingTutorials.cs`, `LoggingInstallation.test.ts`, `LoggingTutorials.test.ts`, `test_logging_installation.py`, and `test_logging_tutorials.py`.

## Scope

- Python (`nyssa-ai-logging`): attaches Nyssa JSONL, stderr, stdout, and opt-in OTel handlers directly to Python's standard `logging` hierarchy via `configure_nyssa_logging` so any module calls `logging.getLogger(__name__)`.
- TypeScript (`@nyssa-ai/logging`): provides ambient `getLogger(category)` backed by the active runtime logging configuration installed via `configureNyssaLogging` / `NyssaLoggingOptions`, eliminating required logger constructor injection.
- Per-package / category-prefix minimum level overrides (`setPackageLevel` / `set_package_level`) across `.NET`, `TypeScript/Node.js`, and `Python`.
- Sibling library adoption (`nyssa-ai-configuration-*`, `nyssa-ai-dbgateway-*`) using ambient loggers by default while redacting sensitive connection strings in database error logs (`redactConnectionString`).

## Out of Scope

- OpenTelemetry span creation, active-span enrichment, and OTel log bridging (owned by `F-302`).
- Log file rotation, retention, and permission mechanics (owned by `F-001`, `F-201`, and `F-202`).

## Inputs

- One-call configuration options (`NyssaLoggingOptions` / builder callbacks), category/package names, and per-package `LogLevel` overrides.

## Outputs

- Configured ambient logging pipeline routing `getLogger(...)` / `logging.getLogger(...)` / `ILogger<T>` records to stderr, stdout, and/or rotating JSONL files according to host and per-package minimum levels.

## Acceptance

- Calling `getLogger(category)` in TypeScript or `logging.getLogger(name)` in Python routes records to all configured destinations without passing logger instances through constructors.
- `setPackageLevel` / `set_package_level` narrows or overrides log levels for matching category prefixes without affecting unrelated packages.
- Sibling TypeScript and Python libraries (`configuration`, `dbgateway`) log through ambient loggers by default and redact connection strings in error diagnostics.
- Unit and tutorial test suites pass across `.NET`, `TypeScript/Node.js`, and `Python`.

## Dependencies

- [F-001](../../features/f-001/feature.md)
- [F-002](../../features/f-002/feature.md)
- [F-101](../../features/f-101/feature.md)
- [F-102](../../features/f-102/feature.md)
- [F-201](../../features/f-201/feature.md)
- [F-202](../../features/f-202/feature.md)
