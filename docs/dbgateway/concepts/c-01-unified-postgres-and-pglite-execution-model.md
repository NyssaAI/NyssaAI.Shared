---
id: C-01
kind: domain-model
status: planned
---

# C-01: Unified PostgreSQL & PGLite Execution Model

## Summary

`NyssaAI.DbGateway` treats local **PGLite** and server **PostgreSQL** as two deployment topologies of one unified **PostgreSQL** dialect. Applications write one set of typed commands, vector queries, structured JSON operations, and schema migrations that run identically on both engines, while legacy **SQLite** remains available in deprecated compatibility mode.

## Core Model / Stages

1. **Provider Selection (`"pglite"` vs. `"postgresql"` vs. deprecated `"sqlite"`):**
   - **PGLite (`"pglite"`):** Single-writer local PostgreSQL engine for developer machines, tests, and single-node tools. Executes under the PostgreSQL dialect.
   - **PostgreSQL (`"postgresql"`):** Pooled multi-process server engine for shared and production workloads. Executes under the PostgreSQL dialect.
   - **SQLite (`"sqlite"`, deprecated):** Legacy embedded provider retained strictly so existing applications continue running while migrating to PGLite or PostgreSQL.

2. **Unified Parameter & Migration Surface:**
   - **Vector Embeddings:** Finite `float32` vectors bind as native vector parameters on PostgreSQL and PGLite (and fall back to binary blobs on legacy SQLite).
   - **Structured JSON & Typed Arrays:** JSON documents bind as structured JSONB and 1-D scalar arrays bind as native arrays on PostgreSQL and PGLite.
   - **PostgreSQL Migration Steps:** Single-dialect PostgreSQL migrations run the same on PostgreSQL and PGLite and fail fast before executing if pointed at a legacy SQLite provider.

## Invariants & Rules

- **One Dialect for Local and Server:** Both `"pglite"` and `"postgresql"` report the PostgreSQL dialect so commands and migrations never branch between them.
- **Finite Vector Validation:** Empty vectors, `NaN`, and infinite float values are rejected at parameter binding time before reaching the database.
- **Backward-Compatible SQLite Deprecation:** Deprecating SQLite emits clear compile-time or runtime warnings without removing behavior or breaking existing paired migrations.
- **Cross-Language Wire Parity:** Connection validation, vector validation, and migration step SHA-256 fingerprints behave identically across `.NET`, `TypeScript`, and `Python`.

## Participating Features

- [F-00.02: Connect to Local PGLite & Pooled PostgreSQL Providers](../features/f-00.02/feature.md): implements local PGLite and pooled PostgreSQL provider lifecycles under one dialect.
- [F-00.03: Deprecate SQLite Provider While Preserving Existing Workloads](../features/f-00.03/feature.md): marks SQLite deprecated while keeping existing callers working.
- [F-01.02: Bind & Read Vector Embeddings for Similarity Queries](../features/f-01.02/feature.md): adds validated vector binding and reading across providers.
- [F-01.03: Bind Structured JSON Documents & Typed Array Parameters](../features/f-01.03/feature.md): adds native JSON document and scalar array parameter binding.
- [F-02.02: Run PostgreSQL-Native Migrations Across PostgreSQL & PGLite](../features/f-02.02/feature.md): adds single-dialect PostgreSQL migration steps running on both PostgreSQL and PGLite.
