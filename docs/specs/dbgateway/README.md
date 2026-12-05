# NyssaAI DbGateway Cross-Language Wire & Behavior Specification

This specification defines the cross-language contracts shared by `NyssaAI.DbGateway` (`.NET 10`), `@nyssa-ai/db-gateway` (`TypeScript / Node.js`), and `nyssa-ai-dbgateway` (`Python 3.12+`).

---

## 1. Providers & Dialects

| `DatabaseProvider` Key | `DbDialect` | Status | Runtime Engine |
| :--- | :--- | :--- | :--- |
| `"postgresql"` | `PostgreSql` | Primary | `.NET`: `NpgsqlSlimDataSourceBuilder` (pooled, TLS enabled). `TS`: `pg.Pool`. `Python`: `psycopg`. |
| `"pglite"` | `PostgreSql` | Primary (Local) | `TS`: embedded `@electric-sql/pglite` with `@electric-sql/pglite-pgvector` (data directory or `memory://`). `.NET` & `Python`: PostgreSQL v3 wire-protocol connection (`MaxPoolSize = 1`) to a local PGLite socket/port. |
| `"sqlite"` | `Sqlite` | Deprecated (Backward-Compatible) | `.NET`: `Microsoft.Data.Sqlite`. `TS`: `better-sqlite3`. `Python`: `sqlite3`. Marked `[Obsolete]` / `@deprecated` / `DeprecationWarning`; all existing behavior and tests remain supported. |

---

## 2. Vector Embedding Contract (`AddVector` / `GetVector`)

- **Parameter Binding (`IParameterBinder`):**
  - `.NET`: `AddVector(string name, ReadOnlyMemory<float> values)` and `AddNullableVector(string name, ReadOnlyMemory<float>? values)`
  - `TypeScript`: `addVector(name: string, values: Float32Array | readonly number[] | null)`
  - `Python`: `add_vector(name: str, values: Sequence[float] | None)`
- **Validation (Before SQL Execution):**
  - Reject empty vectors (`length == 0`) and any non-finite element (`NaN`, `+Infinity`, `-Infinity`) with `ArgumentException` (`.NET`) / `Validation` error (`TS`/`Python`).
- **Wire Representation:**
  - `PostgreSql` (`"postgresql"` and `"pglite"`): Native `pgvector` binary wire format (`.NET`: built-in Native AOT `PgVectorTypeInfoResolverFactory` on `NpgsqlSlimDataSourceBuilder` with zero external `Pgvector` NuGet dependency; `TS`: `@electric-sql/pglite-pgvector` and PostgreSQL vector literals; `Python`: `psycopg` text/binary vector binding).
  - Legacy `Sqlite`: Little-endian IEEE-754 `float32` `BLOB` (`4 * dimensions` bytes).
- **Row Reading (`IDataRecordReader`):**
  - `.NET`: `GetVector(int ordinal)` (`float[]`) and `GetNullableVector(int ordinal)` (`float[]?`).
  - `TypeScript`: `getVector(ordinal: number)` (`Float32Array`) and `getNullableVector(ordinal: number)` (`Float32Array | null`).
  - `Python`: `get_vector(ordinal: int)` (`list[float]`) and `get_nullable_vector(ordinal: int)` (`list[float] | None`).

---

## 3. Structured JSON & Typed Scalar Array Contract

- **JSON Binding (`AddJson` / `addJson` / `add_json`):**
  - Accepts a nullable UTF-8 JSON string.
  - `PostgreSql` (`"postgresql"` and `"pglite"`): Binds as native `jsonb` (`NpgsqlDbType.Jsonb` in `.NET`).
  - Legacy `Sqlite`: Binds as `TEXT` (or `NULL`).
- **Typed 1-D Scalar Arrays (`PostgreSql` dialect):**
  - `.NET`: `.EnableArrays()` on `NpgsqlSlimDataSourceBuilder` with `AddStringArray`, `AddGuidArray`, `AddInt64Array`, `AddInt32Array` (and nullable overloads).
  - `TypeScript` & `Python`: Native PostgreSQL array parameters matching the same 1-D scalar types.

---

## 4. Single-Dialect PostgreSQL Migrations (`MigrationStep.Postgres`)

- **Factory:** `MigrationStep.Postgres(long number, string upSql, string? downSql = null, int? commandTimeoutSeconds = null)` (and `MigrationStep.postgres(...)` / `MigrationStep.postgres(...)` in TS/Python).
- **Execution:** Runs identically on `"postgresql"` and `"pglite"` (`DbDialect.PostgreSql`).
- **Unsupported Dialect Guard:** Attempting to run a `MigrationCatalog` containing any `MigrationStep.Postgres` step against `"sqlite"` MUST fail fast before executing any DDL with a clear validation/unsupported-provider error.
- **Fingerprint Formula:** Preserves the exact cross-language SHA-256 hex formula:
  `${number}:${upSql.Length}:${upSql}:${downSql?.Length ?? -1}:${downSql}`
