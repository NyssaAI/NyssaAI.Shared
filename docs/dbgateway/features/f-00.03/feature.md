---
id: F-00.03
group: "00"
status: completed
---

# F-00.03 Deprecate SQLite Provider While Preserving Existing Workloads

## Summary

Emit clear deprecation diagnostics on SQLite provider usage and types while keeping all existing SQLite queries, transactions, and paired migrations passing without regressions.

## User Need

Teams maintaining existing SQLite-backed Nyssa applications need clear migration signals toward PGLite and PostgreSQL without experiencing sudden breaking changes.

## Conceptual Context

- [C-01: Unified PostgreSQL & PGLite Execution Model](../../concepts/c-01-unified-postgres-and-pglite-execution-model.md): establishes PGLite and PostgreSQL as primary engines while retaining SQLite strictly for backward compatibility.

## Use Cases

- [UC-00.03.01: Surface SQLite Deprecation Without Breaking Callers](uc-00.03.01-surface-sqlite-deprecation-without-breaking-callers.md)

## Scope

- Marking SQLite provider classes, dialect enum members, and registration helpers deprecated across `.NET`, `TypeScript`, and `Python`.
- Directing deprecation messages to `"pglite"` for local embedded use and `"postgresql"` for server deployments.
- Keeping 100% of existing SQLite coercion, transaction, and paired-migration tests passing.

## Out of Scope

- Removing SQLite execution support or adding new SQLite-only features.

## Inputs

- Existing application code or configuration selecting `"sqlite"`.

## Outputs

- Clear compile-time or runtime deprecation warnings paired with uninterrupted execution of existing SQLite workloads.

## Acceptance

- Compiling or invoking SQLite provider APIs surfaces clear deprecation guidance naming PGLite and PostgreSQL.
- All existing SQLite unit and tutorial tests continue to pass across `.NET`, `TypeScript`, and `Python`.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
- [F-00.02](../f-00.02/feature.md)
