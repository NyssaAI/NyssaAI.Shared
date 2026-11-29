---
id: F-302
phase: 3
status: complete
---

# F-302 Configurable Cloud Vault Secret Caching

## Summary

Provides a pluggable secret caching contract (`ISecretCache` / `SecretCache`), an in-memory default (`SecretCacheInMemory`), and a vault decorator (`CloudKeyVaultCaching` / `VaultProviderCaching`) governed by `cacheTTLSeconds` (default `60` seconds) with sibling pre-warming and automatic invalidation on write, remove, and two-phase recovery mutations.

## User Need

Applications that assemble multi-key settings objects or repeatedly read cloud-vault-backed secrets need short-lived, configurable caching to avoid redundant network or CLI round-trips without serving stale values after local writes, deletions, or recovery operations.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented unit and tutorial coverage lives in `CloudKeyVaultBitwardenTests.cs`, `BitwardenVaultTutorials.cs`, `test_bitwarden_vault.py`, and `test_bitwarden_vault_tutorials.py`.

## Scope

- Pluggable `ISecretCache` / `SecretCache` interface and default `SecretCacheInMemory` implementation across `.NET`, `TypeScript/Node.js`, and `Python`.
- `CloudKeyVaultCaching` / `VaultProviderCaching` decorator wrapping any `ICloudKeyVault` (and delegating `ICloudKeyVaultRecovery` when the inner vault implements recovery).
- Configurable `VaultOptions.CacheTTLSeconds` / `cacheTTLSeconds` (in manifest root `keyVaults` or programmatic `VaultOptions`), defaulting to `60` seconds and disabling caching when set to `0`.
- Sibling secret pre-warming when a vault list operation returns multiple secret values inline (e.g., `F-301` Bitwarden `bws`).
- Automatic cache invalidation on `WriteAsync`, `RemoveAsync`, and recovery mutations (`ExecuteAsync`, `ReconcileAsync`).

## Out of Scope

- Distributed or cross-process shared secret caches (callers may supply a custom `ISecretCache` implementation if needed).
- Caching plaintext or `"aesLocal"` local file entries.

## Inputs

- Wrapped `ICloudKeyVault` (and optional `ICloudKeyVaultRecovery`), `VaultOptions.CacheTTLSeconds`, injectable `TimeProvider` / clock, and optional custom `ISecretCache`.

## Outputs

- Cached secret reads within the configured TTL window, sibling pre-warmed entries, and invalidated entries upon mutation.

## Acceptance

- Repeated `GetAsync` reads of a cloud-vault secret within `cacheTTLSeconds` hit the cache without calling the underlying vault again.
- Setting `cacheTTLSeconds` to `0` bypasses caching and forwards every read directly to the underlying vault.
- `WriteAsync`, `RemoveAsync`, and `ICloudKeyVaultRecovery` mutations invalidate affected cache entries immediately.
- Wrapping a recovery-capable vault preserves `ICloudKeyVaultRecovery` delegation across `.NET`, `TypeScript/Node.js`, and `Python`.

## Dependencies

- [F-002](../../features/f-002/feature.md)
- [F-203](../../features/f-203/feature.md)
- [F-204](../../features/f-204/feature.md)
