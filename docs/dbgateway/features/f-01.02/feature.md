---
id: F-01.02
group: "01"
status: completed
---

# F-01.02 Bind & Read Vector Embeddings for Similarity Queries

## Summary

Bind and read validated `float32` vector embeddings cleanly for semantic similarity search, rejecting empty or non-finite values before database execution.

## User Need

AI knowledge systems and retrieval services need fast, safe, reflection-free parameter binding and column reading for high-dimensional vector embeddings without resorting to string concatenation or breaking Native AOT compilation.

## Conceptual Context

- [C-01: Unified PostgreSQL & PGLite Execution Model](../../concepts/c-01-unified-postgres-and-pglite-execution-model.md): defines native vector binding across PostgreSQL and PGLite with binary fallback on legacy SQLite.

## Use Cases

- [UC-01.02.01: Round-Trip Vector Embeddings and Reject Invalid Floats](uc-01.02.01-round-trip-vector-embeddings-and-reject-invalid-floats.md)

## Scope

- Binding non-null and nullable `float32` vector parameters and reading non-null and nullable vector columns cleanly across `.NET`, `TypeScript`, and `Python`.
- Validating every vector before execution to reject empty vectors, `NaN`, and infinite values.
- Using native vector wire encoding on PostgreSQL and PGLite and packed binary encoding on legacy SQLite.

## Out of Scope

- Generating embeddings from external AI providers or managing vector index tuning policies.

## Inputs

- Named vector parameters (`float32` sequences or `null`) and database result rows containing vector columns.

## Outputs

- Bound vector parameters for insert and similarity queries, normalized `float32` arrays on read, or deterministic validation errors on invalid inputs.

## Acceptance

- Storing and querying vector embeddings round-trips exact `float32` values and supports cosine/distance queries on PostgreSQL and PGLite.
- Passing an empty vector, `NaN`, or `Infinity` fails fast before touching the database.
- Native AOT smoke builds pass with zero trim warnings.

## Dependencies

- [F-00.02](../f-00.02/feature.md)
- [F-01.01](../f-01.01/feature.md)
