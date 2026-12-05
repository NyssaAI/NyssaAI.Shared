---
id: F-00.01
group: "00"
status: completed
---

# F-00.01 Execute Typed Commands, Queries & Transactions Without Reflection

## Summary

Run self-contained typed commands, queries, and atomic transaction scopes with automatic connection lifetimes, concurrency latching, and failure rollback across supported runtimes.

## User Need

Application developers need a low-ceremony, reflection-free way to execute SQL commands and atomic multi-step transactions without registering every query in dependency injection or paying ORM overhead.

## Conceptual Context

None.

## Use Cases

None yet.

## Scope

- Executing self-contained non-query commands, single-result commands, and streaming/collection queries on the gateway.
- Managing standalone connection lifetimes and coordinating atomic commit/rollback inside transaction scopes.
- Enforcing single-operation concurrency latching and failed-transaction latching so aborted work can never commit by mistake.

## Out of Scope

- ORM entity tracking, lazy loading, or dynamic reflection mapping.

## Inputs

- Typed command or query objects and transaction delegates.

## Outputs

- Affected row counts, typed query results, and committed or rolled-back transaction outcomes.

## Acceptance

- Standalone commands open, execute, and dispose connections cleanly.
- Transaction scopes commit on success and roll back automatically on thrown errors or cancellation.
- Existing unit and tutorial suites pass across `.NET`, `TypeScript`, and `Python`.

## Dependencies

None.
