# Product

## Purpose

`NyssaAI.DbGateway` is a lightweight, polyglot database gateway for `.NET`, `TypeScript / Node.js`, and `Python` applications in the NyssaAI ecosystem. It gives developers one reflection-free way to run typed SQL commands, transactions, similarity vector queries, structured JSON operations, and fingerprinted schema migrations across local **PGLite** and production **PostgreSQL** without rewriting queries or adopting heavy ORMs.

## Audience

- **Application & Server Engineers:** Building Native AOT `.NET` services, Node.js tools, and Python services that start locally with zero server friction and scale to multi-user PostgreSQL deployments with identical SQL and migrations.
- **AI & Knowledge System Builders:** Storing and querying vector embeddings, structured JSON documents, full-text indexes, and row-level security policies cleanly through typed parameters.
- **Existing SQLite Consumers:** Teams running earlier Nyssa services on SQLite who need clear deprecation notices and uninterrupted backward compatibility while migrating to PGLite or PostgreSQL.

## Problem

Teams building local-first AI tools that also deploy as multi-user servers hit a recurring split: maintaining separate SQLite and PostgreSQL SQL dialects forces duplicate migrations, loses native vector and JSONB indexing, and introduces subtle type coercion bugs. At the same time, heavy ORMs break Native AOT trimming, hide SQL execution, and add startup latency.

## Solution

`NyssaAI.DbGateway` unifies local and server database access around a single PostgreSQL dialect (`PGLite` locally and `PostgreSQL` in production) while keeping legacy SQLite working for existing callers:

- **One Dialect from Laptop to Production:** Local **PGLite** and pooled **PostgreSQL** share the exact same SQL queries, **PostgreSQL Migration Steps**, full-text search, and vector indexing.
- **Zero-Reflection Typed Commands:** Self-contained command and query objects bind parameters and read rows with strict compile-time safety and instant cold starts.
- **First-Class Vector & Structured Data Support:** Built-in parameter binding and row reading for finite `float32` **Vector Embeddings**, **Structured JSON Parameters**, and typed scalar arrays eliminate manual SQL casts and unsafe string interpolation.
- **Safe SQLite Deprecation:** Existing SQLite providers, coercion rules, and paired migrations remain functional and tested while emitting clear deprecation guidance toward PGLite and PostgreSQL.

## Boundaries

- **No Heavy ORM or Lazy Loading:** The gateway does not generate SQL from object graphs, track entity change states, or use runtime reflection.
- **No New SQLite-Only Features:** SQLite is maintained strictly for backward compatibility and receives deprecation notices rather than new engine features.
- **No Application-Level Business Logic:** Domain schemas, authorization policies, and query orchestration live in consuming applications.

## Success

- **Zero-Rewrite Local-to-Server Promotion:** Switching an application between `"pglite"` and `"postgresql"` requires changing only configuration, with zero SQL or migration edits.
- **Safe Native AOT Vector & JSON Queries:** Applications round-trip high-dimensional embeddings and JSONB payloads across `.NET`, `TypeScript`, and `Python` with zero reflection warnings and deterministic validation of invalid floats.
- **Zero Regressions for Legacy SQLite Callers:** Existing SQLite unit and tutorial suites continue passing with clear deprecation diagnostics.

## Core Concepts & Macro-Flows

Foundational domain concepts are maintained in `concepts/` and anchored by canonical terms in [GLOSSARY.md](GLOSSARY.md):

- [C-01: Unified PostgreSQL & PGLite Execution Model](concepts/c-01-unified-postgres-and-pglite-execution-model.md): defines how PGLite and PostgreSQL share one SQL dialect, migration stream, and vector/JSON parameter model while deprecating SQLite cleanly.

## Features

The feature catalog and detailed feature guides are maintained in [features.md](features.md) and `features/`.

## Tech Stack

Runtime, framework, storage, tooling, and environment choices are maintained separately in [tech-stack.md](tech-stack.md).
