---
id: F-301
phase: 3
status: complete
---

# F-301 Bitwarden Secrets Manager (`bws`) Vault Provider

## Summary

Provides the built-in Bitwarden Secrets Manager cloud vault adapter (`CloudKeyVaultBitwarden` / `VaultProviderBitwarden` and `CloudKeyVaultFactoryBitwarden`, `kind: "bitwarden"`) across `.NET`, `TypeScript/Node.js`, and `Python`, executing the `bws` CLI with encrypted manifest access tokens, inline-value `bws secret list` read optimization, sibling secret cache pre-warming, and `ICloudKeyVaultRecovery` support.

## User Need

Teams using Bitwarden Secrets Manager need an out-of-the-box vault provider that integrates directly with `config-manifest.json` root `keyVaults` without writing custom vault boilerplate, while minimizing `bws` subprocess overhead on multi-secret reads.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented tutorial and unit coverage lives in `BitwardenVaultTutorials.cs`, `test_bitwarden_vault_tutorials.py`, `CloudKeyVaultBitwardenTests.cs`, and `test_bitwarden_vault.py`.

## Scope

- Registering `CloudKeyVaultFactoryBitwarden` (`kind: "bitwarden"`) by default across `.NET`, `TypeScript/Node.js`, and `Python`.
- Reading the Bitwarden machine access token from `VaultOptions.Secrets` (encrypted on disk via `F-002` `ManifestSecretEnvelope`) and target `projectId` from `VaultOptions.Settings`, passing the access token to the `bws` CLI without logging secret values.
- Implementing `ICloudKeyVault` (`ReadAsync`, `WriteAsync`, `RemoveAsync`) and `ICloudKeyVaultRecovery` (`StoreIdentity`, `PrepareAsync`, `ExecuteAsync`, `ReconcileAsync`) backed by `bws`.
- Eliminating redundant `bws secret get` subprocess calls when `bws secret list` returns secret values inline, and exposing sibling secret values for cache pre-warming when wrapped by `F-302`.

## Out of Scope

- Bundling or auto-installing the `bws` CLI binary on the host machine.
- Generic secret caching mechanics and TTL eviction (owned by `F-302`).

## Inputs

- Root manifest or programmatic `VaultOptions` with `kind: "bitwarden"`, `settings.projectId`, and `secrets.accessToken`.
- `bws` CLI executable available on `PATH` (or injected process runner in tests).

## Outputs

- `ICloudKeyVault` / `ICloudKeyVaultRecovery` adapter registered under the configured `VaultOptions.Name`.
- Remote secret CRUD operations in Bitwarden Secrets Manager and local `ConfigurationPointer` entries in `<namespace>.json`.

## Acceptance

- Saving, reading, moving, and removing secrets through a `"bitwarden"` vault works identically across `.NET`, `TypeScript/Node.js`, and `Python`.
- `bws secret list` inline values satisfy reads without issuing redundant `bws secret get` calls and pre-warm sibling secrets when paired with `F-302`.
- Access tokens are never written in plaintext to `config-manifest.json` or emitted to logs.
- Unit and tutorial tests pass across all three language packages.

## Dependencies

- [F-002](../../features/f-002/feature.md)
- [F-203](../../features/f-203/feature.md)
- [F-204](../../features/f-204/feature.md)
