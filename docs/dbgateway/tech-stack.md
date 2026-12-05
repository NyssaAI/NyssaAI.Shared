# Tech Stack

Record high-level technology context for planning. Keep this file descriptive.

## Stack Summary

`NyssaAI.DbGateway` is a polyglot database access library in `NyssaAI.Shared`, shipping as `NyssaAI.DbGateway` (`.NET 10` Native AOT), `@nyssa-ai/db-gateway` (`TypeScript / Node.js`), and `nyssa-ai-dbgateway` (`Python 3.12+`). It standardizes on **PostgreSQL** and **PGLite** (`DbDialect.PostgreSql`) with `pgvector` and `jsonb` support, while maintaining deprecated **SQLite** support for backward compatibility.

## Languages and Runtimes

- **C# / .NET 10 (`nyssa-ai-dbgateway-cs/`):** `net10.0`, `IsAotCompatible=true`, zero reflection, `Npgsql` (`NpgsqlSlimDataSourceBuilder`), `Pgvector.Npgsql` (`.UseVector()`), and legacy `Microsoft.Data.Sqlite`.
- **TypeScript / Node.js >= 24 (`nyssa-ai-dbgateway-ts/`):** ESM TypeScript, `pg` (PostgreSQL), `@electric-sql/pglite` (embedded WASM PGLite), `pgvector`, and legacy `better-sqlite3`.
- **Python >= 3.12 (`nyssa-ai-dbgateway-py/`):** `mypy --strict`, `psycopg` (PostgreSQL and wire-protocol PGLite), `pgvector`, and legacy `sqlite3`.

## Frameworks and Services

- **PostgreSQL & PGLite Providers:**
  - `DbProviderPostgres` (`"postgresql"`): Pooled connections via `NpgsqlSlimDataSourceBuilder` with `.EnableTransportSecurity()`, `.UseVector()`, and `.EnableArrays()` in `.NET`; `pg.Pool` in TypeScript; `psycopg` in Python.
  - `DbProviderPgLite` (`"pglite"`): Embedded `@electric-sql/pglite` (data directory or in-memory) in TypeScript; PostgreSQL v3 wire-protocol single-writer connection (`MaxPoolSize = 1`) to a local PGLite socket/port in `.NET` and `Python`.
- **Deprecated SQLite Provider (`"sqlite"`):** Marked `[Obsolete]` (`.NET`), `@deprecated` (`TypeScript`), and `DeprecationWarning` (`Python`), preserved for existing consumers.
- **Configuration & Logging Integration:** Integrates with `NyssaAI.Configuration` (`nyssa.dbgateway` namespace) and `NyssaAI.Logging`.

## Storage and Artifacts

- **Vector Embeddings:** Native `pgvector` binary wire format on PostgreSQL and PGLite; packed IEEE-754 little-endian `float32` `BLOB` on legacy SQLite.
- **JSON Documents & Arrays:** Native `jsonb` (`NpgsqlDbType.Jsonb`) and typed 1-D arrays (`string[]`, `Guid[]`, `long[]`, `int[]`) on PostgreSQL and PGLite; UTF-8 `TEXT` fallback for JSON on legacy SQLite.
- **Migrations:** `MigrationCatalog` with SHA-256 step fingerprints, PostgreSQL transaction-scoped advisory locks (`pg_try_advisory_xact_lock(564535375002)`), and `MigrationStep.Postgres(...)` for PostgreSQL/PGLite-only catalogs.

## Tooling

- **.NET:** `dotnet build NyssaAI.Shared.slnx`, `./scripts/run-tests.ps1`, `python .nyssa-ai/dev-standards/csharp/scripts/check_adoption.py . --run`, `bash scripts/verify-native.sh`.
- **TypeScript:** `npm --prefix nyssa-ai-dbgateway-ts run build` and `npm --prefix nyssa-ai-dbgateway-ts test`.
- **Python:** `python -m mypy nyssa-ai-dbgateway-py/src --strict` and `python -m pytest nyssa-ai-dbgateway-py/test`.

## Constraints and Unknowns

- **Native AOT Compatibility:** `NpgsqlSlimDataSourceBuilder` + `Pgvector.Npgsql` `.UseVector()` must pass Native AOT smoke tests (`nyssa-ai-dbgateway-cs/test/aot_smoke`) with zero trim warnings.
- **Cross-Language Parity:** Parameter coercion, vector validation (`NaN`/`Infinity`/empty rejection), and `MigrationStep.Postgres` fingerprint formulas must match identically across C#, TypeScript, and Python.
