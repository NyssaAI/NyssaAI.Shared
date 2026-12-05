---
id: F-01.01
group: "01"
status: completed
---

# F-01.01 Normalize Scalar, Identifier & Timestamp Parameters Across Engines

## Summary

Bind and read strings, integers, decimals, booleans, unique identifiers, UTC timestamps, and binary payloads consistently without runtime reflection.

## User Need

Application authors need predictable parameter binding and row reading for common scalar types without writing dialect-specific conversion code.

## Conceptual Context

None.

## Use Cases

None yet.

## Scope

- Binding and reading `string`, `int`, `long`, `double`, `decimal`, `bool`, `Guid`, `DateTimeOffset`, `byte[]`, and explicit database nulls consistently across supported providers.

## Out of Scope

- Vector embeddings (`F-01.02`) and structured JSON or array parameters (`F-01.03`).

## Inputs

- Typed parameter values and active database result rows.

## Outputs

- Bound SQL parameters and normalized strongly typed column values.

## Acceptance

- All existing scalar coercion unit and tutorial tests pass across `.NET`, `TypeScript`, and `Python`.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
