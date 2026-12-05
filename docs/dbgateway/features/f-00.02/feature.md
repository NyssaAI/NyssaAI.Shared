---
id: F-00.02
group: "00"
status: completed
---

# F-00.02 Connect to Local PGLite & Pooled PostgreSQL Providers

## Summary

Open local single-writer PGLite connections or pooled production PostgreSQL connections under one unified PostgreSQL dialect so applications promote from local development to server hosting with zero SQL changes.

## User Need

Developers want zero-friction local PostgreSQL execution during development and testing that uses the exact same SQL syntax, extensions, and migrations as their pooled production PostgreSQL servers.

## Conceptual Context

- [C-01: Unified PostgreSQL & PGLite Execution Model](../../concepts/c-01-unified-postgres-and-pglite-execution-model.md): defines how PGLite and PostgreSQL share one unified PostgreSQL dialect.

## Use Cases

- [UC-00.02.01: Open Local PGLite and Pooled PostgreSQL Connections](uc-00.02.01-open-local-pglite-and-pooled-postgresql-connections.md)

## Scope

- Registering and validating the `"pglite"` provider alongside `"postgresql"`, both reporting the PostgreSQL dialect.
- Supporting embedded local PGLite execution in JavaScript runtimes and single-writer local wire-protocol PGLite connections in `.NET` and `Python`.
- Validating connection settings fail-fast before opening connections and enforcing safe transport security on remote PostgreSQL connections.

## Out of Scope

- Deprecation notices for legacy SQLite (owned by `F-00.03`).
- Vector or JSON parameter binding (owned by `F-01.02` and `F-01.03`).

## Inputs

- Provider selection (`"pglite"` or `"postgresql"`), connection string or local data path, and command timeout settings.

## Outputs

- Ready database gateway connections operating under the unified PostgreSQL dialect, or clear validation errors when settings are malformed.

## Acceptance

- Switching configuration between `"pglite"` and `"postgresql"` executes identical commands, queries, and transactions without modifying application SQL.
- Invalid connection strings or pool bounds fail fast with actionable validation errors.
- Provider unit and tutorial suites pass across `.NET`, `TypeScript`, and `Python`.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
