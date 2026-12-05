---
id: F-01.03
group: "01"
status: completed
---

# F-01.03 Bind Structured JSON Documents & Typed Array Parameters

## Summary

Bind structured JSON documents and typed one-dimensional scalar arrays cleanly without manual SQL type casts or string interpolation.

## User Need

Services filtering by lists of tags or source identifiers and storing structured JSON metadata need direct parameter binding that works cleanly under Native AOT without repetitive SQL cast boilerplate.

## Conceptual Context

- [C-01: Unified PostgreSQL & PGLite Execution Model](../../concepts/c-01-unified-postgres-and-pglite-execution-model.md): defines native structured JSON and array binding on PostgreSQL and PGLite.

## Use Cases

- [UC-01.03.01: Bind JSON Documents and Typed Scalar Arrays](uc-01.03.01-bind-json-documents-and-typed-scalar-arrays.md)

## Scope

- Binding nullable JSON document strings natively as structured JSON on PostgreSQL and PGLite (with text fallback on legacy SQLite).
- Binding one-dimensional string, GUID, 64-bit integer, and 32-bit integer arrays natively on PostgreSQL and PGLite.

## Out of Scope

- Reflection-based object serialization inside the database gateway.

## Inputs

- Serialized JSON document strings and typed one-dimensional scalar arrays.

## Outputs

- Properly typed SQL parameters accepted directly by JSONB operators and `ANY(@ids)` array filters.

## Acceptance

- JSON documents bind directly to `jsonb` columns without explicit SQL casts.
- Typed scalar arrays bind directly to `= ANY(@values)` predicates across `.NET`, `TypeScript`, and `Python`.
- Native AOT smoke builds pass with zero trim warnings.

## Dependencies

- [F-00.02](../f-00.02/feature.md)
- [F-01.01](../f-01.01/feature.md)
