# Product Feature Progress

| Feature Group | Complete / Total | % Complete |
| --- | --- | --- |
| Group 00: Foundation & Provider Lifecycle | 1 / 3 | 33% |
| Group 01: Parameter Coercion, Vector Embeddings & Structured Data | 1 / 3 | 33% |
| Group 02: Schema Migrations & Release Verification | 1 / 2 | 50% |
| **Overall** | **3 / 8** | **38%** |

---

## How to Use This Feature Inventory

This document catalogs product capabilities for `NyssaAI.DbGateway` (`.NET`), `@nyssa-ai/db-gateway` (`TypeScript / Node.js`), and `nyssa-ai-dbgateway` (`Python`) in non-technical, user-focused language.

| Numbering Pattern | Canonical Name | Segment Definitions | Path / Location |
| :--- | :--- | :--- | :--- |
| **`C-nn`**<br>*(e.g. `C-01`)* | **Concept ID** | • **`nn` = Concept Number** (`01` to `99`): Sequential atomic domain model or cross-feature macro-flow. | `concepts/c-nn-short-slug.md` |
| **`F-gg.nn`**<br>*(e.g. `F-01.02`)* | **Feature ID** | • **`gg` = Feature Group** (`00` to `99`): Cohesive functional area clustering related features (`00` = Foundation).<br>• **`nn` = Feature Number** (`01` to `99`): Sequential feature within that Feature Group. | `features/f-gg.nn/feature.md` |
| **`UC-gg.nn.uu`**<br>*(e.g. `UC-01.02.01`)* | **Use Case ID** | • **`gg` = Feature Group** (`00` to `99`): Inherited from parent Feature.<br>• **`nn` = Feature Number** (`01` to `99`): Inherited from parent Feature.<br>• **`uu` = Use Case Number** (`01` to `99`): Sequential actor workflow within `F-gg.nn`. | `features/f-gg.nn/uc-gg.nn.uu-short-slug.md` |
| **`DP-pp.ss`**<br>*(e.g. `DP-01.03`)* | **Development Plan Step ID** | • **`pp` = Phase** (`00` to `99`): Technical delivery stage in build order.<br>• **`ss` = Step** (`01` to `99`): Ordered unit of delivery work within Phase `pp`. | `plans/development-plan.md` |

---

## Feature Checklist Summary

### Group 00: Foundation & Provider Lifecycle

- [x] F-00.01: Execute Typed Commands, Queries & Transactions Without Reflection
- [ ] F-00.02: Connect to Local PGLite & Pooled PostgreSQL Providers
- [ ] F-00.03: Deprecate SQLite Provider While Preserving Existing Workloads

### Group 01: Parameter Coercion, Vector Embeddings & Structured Data

- [x] F-01.01: Normalize Scalar, Identifier & Timestamp Parameters Across Engines
- [ ] F-01.02: Bind & Read Vector Embeddings for Similarity Queries
- [ ] F-01.03: Bind Structured JSON Documents & Typed Array Parameters

### Group 02: Schema Migrations & Release Verification

- [x] F-02.01: Apply Paired & Universal Schema Migrations with Fingerprint Checks
- [ ] F-02.02: Run PostgreSQL-Native Migrations Across PostgreSQL & PGLite

---

## Feature Inventory

### Group 00: Foundation & Provider Lifecycle

**F-00.01: Execute Typed Commands, Queries & Transactions Without Reflection**  
Run self-contained typed commands, queries, and atomic transaction scopes with automatic connection lifetimes, concurrency latching, and failure rollback across supported runtimes.  
[Feature Guide: Execute Typed Commands, Queries & Transactions Without Reflection](features/f-00.01/feature.md)

**F-00.02: Connect to Local PGLite & Pooled PostgreSQL Providers**  
Open local single-writer PGLite connections or pooled production PostgreSQL connections under one unified PostgreSQL dialect so applications promote from local development to server hosting with zero SQL changes.  
[Feature Guide: Connect to Local PGLite & Pooled PostgreSQL Providers](features/f-00.02/feature.md)

**F-00.03: Deprecate SQLite Provider While Preserving Existing Workloads**  
Emit clear deprecation diagnostics on SQLite provider usage and types while keeping all existing SQLite queries, transactions, and paired migrations passing without regressions.  
[Feature Guide: Deprecate SQLite Provider While Preserving Existing Workloads](features/f-00.03/feature.md)

### Group 01: Parameter Coercion, Vector Embeddings & Structured Data

**F-01.01: Normalize Scalar, Identifier & Timestamp Parameters Across Engines**  
Bind and read strings, integers, decimals, booleans, unique identifiers, UTC timestamps, and binary payloads consistently without runtime reflection.  
[Feature Guide: Normalize Scalar, Identifier & Timestamp Parameters Across Engines](features/f-01.01/feature.md)

**F-01.02: Bind & Read Vector Embeddings for Similarity Queries**  
Bind and read validated `float32` vector embeddings cleanly for semantic similarity search, rejecting empty or non-finite values before database execution.  
[Feature Guide: Bind & Read Vector Embeddings for Similarity Queries](features/f-01.02/feature.md)

**F-01.03: Bind Structured JSON Documents & Typed Array Parameters**  
Bind structured JSON documents and typed one-dimensional scalar arrays cleanly without manual SQL type casts or string interpolation.  
[Feature Guide: Bind Structured JSON Documents & Typed Array Parameters](features/f-01.03/feature.md)

### Group 02: Schema Migrations & Release Verification

**F-02.01: Apply Paired & Universal Schema Migrations with Fingerprint Checks**  
Apply SemVer-pinned universal and dialect-paired schema migrations atomically with SHA-256 fingerprint verification and concurrent migration locking.  
[Feature Guide: Apply Paired & Universal Schema Migrations with Fingerprint Checks](features/f-02.01/feature.md)

**F-02.02: Run PostgreSQL-Native Migrations Across PostgreSQL & PGLite**  
Define and apply single-dialect PostgreSQL schema migrations (including vector, full-text, and row-level security definitions) across both PostgreSQL and PGLite while rejecting unsupported engines before execution.  
[Feature Guide: Run PostgreSQL-Native Migrations Across PostgreSQL & PGLite](features/f-02.02/feature.md)
