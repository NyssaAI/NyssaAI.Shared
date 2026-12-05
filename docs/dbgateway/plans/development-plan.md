# Development Plan

This document lists delivery steps in build order for `NyssaAI.DbGateway` (`.NET`), `@nyssa-ai/db-gateway` (`TypeScript / Node.js`), and `nyssa-ai-dbgateway` (`Python`). [features.md](../features.md) owns the feature catalog, [concepts/](../concepts/c-01-unified-postgres-and-pglite-execution-model.md) owns domain models, [GLOSSARY.md](../GLOSSARY.md) owns Ubiquitous Language, and [tech-stack.md](../tech-stack.md) owns technology context.

---

## Steps

### Phase 00: Baseline Dual-Engine Gateway (Shipped v0.3.0)

- [x] DP-00.01: Deliver reflection-free typed commands, queries, and transaction scopes across .NET, TypeScript, and Python ([F-00.01](../features/f-00.01/feature.md))
- [x] DP-00.02: Deliver scalar, GUID, boolean, timestamp, and binary parameter/reader coercion ([F-01.01](../features/f-01.01/feature.md), after: DP-00.01)
- [x] DP-00.03: Deliver paired and universal schema migrations with SHA-256 fingerprint verification ([F-02.01](../features/f-02.01/feature.md), after: DP-00.02)

### Phase 01: PGLite Provider, SQLite Deprecation, Vector/JSON Bindings & PostgreSQL Migrations

- [x] DP-01.01: Add `"pglite"` provider (`DbDialect.PostgreSql`) across .NET, TypeScript, and Python ([UC-00.02.01](../features/f-00.02/uc-00.02.01-open-local-pglite-and-pooled-postgresql-connections.md), after: DP-00.03)
    - Rationale: Establishes the local PostgreSQL-dialect execution engine so downstream vector, JSONB, and PostgreSQL migration features work on laptops and in production.
    - Concepts: Implements [C-01: Unified PostgreSQL & PGLite Execution Model](../concepts/c-01-unified-postgres-and-pglite-execution-model.md) and `docs/specs/dbgateway/README.md`.
    - Gotchas: Use `@electric-sql/pglite` in TypeScript and single-writer (`MaxPoolSize = 1`) wire-protocol `NpgsqlSlimDataSourceBuilder` / `psycopg` connections in `.NET` and `Python`.
    - Verify: run unit and provider tutorial suites across `.NET`, `TypeScript`, and `Python` verifying `"pglite"` opens and executes under `DbDialect.PostgreSql`.
- [x] DP-01.02: Mark `"sqlite"` deprecated across .NET, TypeScript, and Python while preserving full backward compatibility ([UC-00.03.01](../features/f-00.03/uc-00.03.01-surface-sqlite-deprecation-without-breaking-callers.md), after: DP-01.01)
    - Rationale: Signals the move to PGLite/PostgreSQL to consumers without breaking existing `NyssaAI.Server` or CLI SQLite deployments.
    - Concepts: Enforces backward-compatibility invariants in [C-01: Unified PostgreSQL & PGLite Execution Model](../concepts/c-01-unified-postgres-and-pglite-execution-model.md).
    - Gotchas: Apply `[Obsolete]` (`.NET`), `@deprecated` (`TypeScript`), and `DeprecationWarning` (`Python`) without triggering `TreatWarningsAsErrors` failures inside `NyssaAI.DbGateway`'s own backward-compatibility tests.
    - Verify: run all existing SQLite unit and use-case tests across `.NET`, `TypeScript`, and `Python` and confirm 100% pass with deprecation diagnostics documented.
- [x] DP-01.03: Add validated `AddVector` / `GetVector` (`pgvector`) support on `NpgsqlSlimDataSourceBuilder`, `pg`/`pglite`, and `psycopg` ([UC-01.02.01](../features/f-01.02/uc-01.02.01-round-trip-vector-embeddings-and-reject-invalid-floats.md), after: DP-01.01)
    - Rationale: Enables semantic similarity search in `NyssaAI.SecondBrain` and other AI services without reflection or string-interpolated vector literals.
    - Concepts: Implements vector wire rules in `docs/specs/dbgateway/README.md` and [C-01: Unified PostgreSQL & PGLite Execution Model](../concepts/c-01-unified-postgres-and-pglite-execution-model.md).
    - Gotchas: Wire `Pgvector.Npgsql` `.UseVector()` on `NpgsqlSlimDataSourceBuilder` and verify Native AOT trimming (`nyssa-ai-dbgateway-cs/test/aot_smoke`); reject empty, `NaN`, and `±Infinity` vectors before SQL execution; pack little-endian `float32` `BLOB` on legacy SQLite.
    - Verify: run vector round-trip, null-vector, invalid-float rejection, and `pgvector` HNSW cosine distance tests across `.NET`, `TypeScript`, and `Python`.
- [x] DP-01.04: Add `AddJson` (`jsonb`) and typed 1-D scalar array parameter bindings ([UC-01.03.01](../features/f-01.03/uc-01.03.01-bind-json-documents-and-typed-scalar-arrays.md), after: DP-01.01)
    - Rationale: Eliminates manual `CAST(@p AS jsonb)` and array workarounds across frontmatter, metadata, and source-ID filter queries.
    - Concepts: Implements JSON and array binding rules in `docs/specs/dbgateway/README.md`.
    - Gotchas: Enable `.EnableArrays()` on `NpgsqlSlimDataSourceBuilder` and bind `NpgsqlDbType.Jsonb` cleanly on PostgreSQL/PGLite with UTF-8 `TEXT` fallback on legacy SQLite.
    - Verify: run JSONB and array binding unit and integration tests across `.NET`, `TypeScript`, and `Python`.
- [x] DP-01.05: Add `MigrationStep.Postgres(...)` single-dialect migrations and run full `dev-standards` and Native AOT gates ([UC-02.02.01](../features/f-02.02/uc-02.02.01-apply-postgres-migrations-and-block-unsupported-engines.md), after: DP-01.02, DP-01.03, DP-01.04)
    - Rationale: Allows PostgreSQL-native applications (`CREATE EXTENSION vector`, `HNSW`, `tsvector`, `ROW LEVEL SECURITY`) to author clean migrations without dummy SQLite DDL.
    - Concepts: Implements single-dialect migration fingerprinting in `docs/specs/dbgateway/README.md`.
    - Gotchas: Preserve identical SHA-256 fingerprint formula across C#, TypeScript, and Python; fail fast before executing any DDL if a `MigrationStep.Postgres` catalog runs against `"sqlite"`.
    - Verify: run `./scripts/run-tests.ps1`, `python .nyssa-ai/dev-standards/csharp/scripts/check_adoption.py . --run`, `bash scripts/verify-native.sh`, and TypeScript/Python test suites.
