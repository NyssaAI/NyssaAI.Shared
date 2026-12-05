---
id: F-02.02
group: "02"
status: completed
---

# F-02.02 Run PostgreSQL-Native Migrations Across PostgreSQL & PGLite

## Summary

Define and apply single-dialect PostgreSQL schema migrations (including vector, full-text, and row-level security definitions) across both PostgreSQL and PGLite while rejecting unsupported engines before execution.

## User Need

PostgreSQL-native applications need to declare extensions, vector indexes, full-text indexes, and row-level security policies cleanly in their migration catalog without authoring fake SQLite placeholder statements.

## Conceptual Context

- [C-01: Unified PostgreSQL & PGLite Execution Model](../../concepts/c-01-unified-postgres-and-pglite-execution-model.md): defines single-dialect PostgreSQL migration execution across both PostgreSQL and PGLite.

## Use Cases

- [UC-02.02.01: Apply PostgreSQL Migrations and Block Unsupported Engines](uc-02.02.01-apply-postgres-migrations-and-block-unsupported-engines.md)

## Scope

- Adding single-dialect PostgreSQL migration step construction without requiring a SQLite SQL string.
- Executing those steps identically on both `"postgresql"` and `"pglite"` with matching SHA-256 fingerprints across `.NET`, `TypeScript`, and `Python`.
- Failing fast before executing any DDL if a catalog containing PostgreSQL-only steps is run against a legacy SQLite provider.

## Out of Scope

- Non-transactional online index maintenance outside the migration runner.

## Inputs

- PostgreSQL-only migration steps, release pins, and an active gateway provider.

## Outputs

- Migrated PostgreSQL or PGLite schema with verified fingerprints, or an immediate pre-flight error when pointed at an unsupported provider.

## Acceptance

- A catalog using PostgreSQL-only steps applies cleanly on both `"pglite"` and `"postgresql"` with identical fingerprints across all three runtimes.
- Running the same catalog against `"sqlite"` fails before executing any statement and leaves the database untouched.

## Dependencies

- [F-00.02](../f-00.02/feature.md)
- [F-02.01](../f-02.01/feature.md)
