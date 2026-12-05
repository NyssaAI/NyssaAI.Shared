# Ubiquitous Language Glossary

> [!IMPORTANT] Scope Directive
> Authoritative Ubiquitous Language for `NyssaAI.DbGateway` across `.NET`, `TypeScript / Node.js`, and `Python`. All product planning documents, engineering plans, source code, and tests must use these canonical domain terms and avoid banned synonyms.

## Canonical Domain Terms

| Canonical Term | Code / Config Form | Definition & Boundary |
| :--- | :--- | :--- |
| **Database Gateway** | `IDbGateway` / `DbGateway` | The single reflection-free entry point executing typed commands, queries, and transaction scopes without ORM mapping or per-command DI registration. |
| **Database Provider** | `IDbProvider` (`"postgresql"`, `"pglite"`, deprecated `"sqlite"`) | The concrete connection factory behind the gateway. `"pglite"` and `"postgresql"` are the primary local-to-server engines; `"sqlite"` is deprecated and maintained for backward compatibility. |
| **Database Dialect** | `DbDialect.PostgreSql`, deprecated `DbDialect.Sqlite` | The SQL dialect selector passed to commands and migrations. Both `"postgresql"` and `"pglite"` execute under `DbDialect.PostgreSql`. |
| **PGLite Provider** | `DbProviderPgLite` / `"pglite"` | Local embedded or single-writer PostgreSQL provider enabling full PostgreSQL SQL, migrations, vector embeddings, and JSONB without a full server deployment. |
| **Typed Command** | `IDbNonQuery`, `IDbCommand<TResult>`, `IDbQuery<TRow>` | A self-contained record encapsulating SQL text, parameter binding, and result row mapping. |
| **Parameter Binder** | `IParameterBinder` | Reflection-free parameter binding surface supporting scalars, identifiers, timestamps, binary payloads, **Vector Embeddings**, **Structured JSON Parameters**, and scalar arrays. |
| **Record Reader** | `IDataRecordReader` | Dialect-normalized column reader materializing scalars, timestamps, binary payloads, and **Vector Embeddings** without runtime reflection. |
| **Vector Embedding** | `AddVector` / `GetVector` (`float32` vector) | A finite, non-empty `float32` embedding array bound as `pgvector` on PostgreSQL and PGLite (and packed little-endian `float32` binary on legacy SQLite). |
| **Structured JSON Parameter** | `AddJson` (`jsonb`) | A JSON document string bound as `jsonb` on PostgreSQL and PGLite (and UTF-8 text on legacy SQLite). |
| **Migration Catalog** | `MigrationCatalog` | An immutable, SemVer-pinned catalog of contiguous numbered schema migration steps validated by SHA-256 fingerprints before execution. |
| **PostgreSQL Migration Step** | `MigrationStep.Postgres` | A single-dialect migration step executing PostgreSQL-native DDL on both `"postgresql"` and `"pglite"` without requiring a SQLite counterpart. |

## Banned Synonyms & Drift

| Banned Term / Pattern | Canonical Replacement | Reason |
| :--- | :--- | :--- |
| `ORM Entity Context` | **Database Gateway** + **Typed Command** | `NyssaAI.DbGateway` stays reflection-free and Native AOT safe with explicit SQL commands. |
| `SQLite-First New Feature` | **PostgreSQL** + **PGLite** (`DbDialect.PostgreSql`) | New capabilities target the unified PostgreSQL dialect; SQLite is deprecated and compatibility-only. |
| `Unparameterized Vector Literal` | **Vector Embedding** (`AddVector` / `GetVector`) | Prevents SQL injection and avoids slow string formatting of high-dimensional embeddings. |
