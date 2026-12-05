---
id: F-02.01
group: "02"
status: completed
---

# F-02.01 Apply Paired & Universal Schema Migrations with Fingerprint Checks

## Summary

Apply SemVer-pinned universal and dialect-paired schema migrations atomically with SHA-256 fingerprint verification and concurrent migration locking.

## User Need

Applications need deterministic, tamper-checked schema upgrades that coordinate safely across concurrent startups and verify applied history before mutating tables.

## Conceptual Context

None.

## Use Cases

None yet.

## Scope

- Defining contiguous numbered universal and paired migration steps pinned to exact SemVer releases.
- Verifying applied step SHA-256 fingerprints before running new steps and acquiring transaction-scoped migration locks.

## Out of Scope

- Single-dialect PostgreSQL-only migration steps (owned by `F-02.02`).

## Inputs

- Immutable migration catalog and target SemVer release pin.

## Outputs

- Upgraded database schema and structured migration report.

## Acceptance

- Existing paired and universal migration unit and tutorial suites pass across `.NET`, `TypeScript`, and `Python`.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
