---
id: F-02.03
group: "02"
status: completed
---

# F-02.03 Cloud Key Vault Adaptation

## Summary

Connects external secret vault packages (`ICloudKeyVaultFactory` and `ICloudKeyVault`) to `ConfigurationStore` so secrets remain in the remote vault while `<namespace>.json` stores only a `ConfigurationPointer`, supporting both static bootstrap secrets and OAuth bearer token authentication (`IAccessTokenSource`).

## User Need

Enterprise and team applications need to keep shared or regulated secrets in a remote key vault (such as Bitwarden Secrets Manager, Azure Key Vault, or HashiCorp Vault) while application modules read and write them through the exact same `IConfiguration` methods used for local settings.

## Use Cases

- [UC-02.03.01: Save and Read Secret Through a Cloud Key Vault](uc-02.03.01-save-and-read-secret-in-cloud-vault.md)
- [UC-02.03.02: Assemble a Multi-Provider Settings Object](uc-02.03.02-assemble-multi-provider-settings-object.md)
- [UC-02.03.03: Block Circular Vault Credential Storage](uc-02.03.03-block-circular-vault-credential.md)

## Scope

- Public vault contracts in `Contracts`:
  - `ICloudKeyVaultFactory`: declares `Kind`, creates an `ICloudKeyVault` instance from `VaultOptions` and optional `IAccessTokenSource`, and optionally supplies `OAuthOptions` via `Authorization(VaultOptions)` when the vault authenticates with OAuth2.
  - `ICloudKeyVault`: implements `ReadAsync(ConfigurationPointer)`, `WriteAsync(namespace, key, value)`, and `RemoveAsync(ConfigurationPointer)` returning `Result<ConfigurationRemoval>`.
  - `ConfigurationPointer`: represents the local reference stored in `<namespace>.json` (`value: "<pointer>"`, `provider: "<vaultName>"`, with `encrypted` omitted because the local pointer itself is not ciphertext).
- `AccessTokenSource` (`IAccessTokenSource`):
  - Supplied to vault factories when `VaultOptions.Credential` names a local `namespace/key` entry.
  - Resolves the bearer token through `ConfigurationStore` (automatically leveraging `F-02.02` token refresh and locking) without exposing refresh tokens or encryption keys to the vault package.
- Circular credential protection (`CircularCredential`):
  - Refuses writes that attempt to store a vault's configured `credential` entry inside that same vault provider, and refuses token-source reads if the credential entry resolves through the vault it authenticates.
- Static secret delivery via `VaultOptions.Secrets` (with redaction so secret values are never logged).

## Out of Scope

- Concrete built-in cloud vault providers such as Bitwarden Secrets Manager (`F-03.01`) and cloud vault secret caching decorators (`F-03.02`).
- Guarded two-phase recovery preparation/reconciliation (`ICloudKeyVaultRecovery`, owned by `F-02.04`).

## Inputs

- Registered `ICloudKeyVaultFactory` instances matched by `VaultOptions.Kind`.
- Resolved `VaultOptions` (`Name`, `Kind`, `Endpoint`, `Credential`, `CacheTTLSeconds`, `Settings`, `Secrets`) layered from `BootstrapOptions` (`KeyVault` / `KeyVaults`) and root `keyVaults` in `config-manifest.json`.

## Outputs

- Internal `IConfigurationProvider` adapter(s) registered under each configured `VaultOptions.Name`.
- Local `ConfigurationPointer` entries in `<namespace>.json` and remote secret reads/writes/deletions delegated to `ICloudKeyVault`.

## Acceptance

- Saving a value with `provider: "<vaultName>"` writes the secret to `ICloudKeyVault.WriteAsync` and records only the returned `ConfigurationPointer` and `"provider": "<vaultName>"` in `<namespace>.json`.
- Reading that entry resolves the secret through `ICloudKeyVault.ReadAsync(pointer)`, including when assembled as part of a multi-provider namespace DTO (`GetAsAsync<T>(namespace)`).
- Configuring a vault with an OAuth `credential` (`"ns/key"`) supplies a working `IAccessTokenSource` to the vault factory and blocks `CircularCredential` self-reference on both read and write.
- `.NET`, `TypeScript/Node.js`, and `Python` implementations support multiple pluggable cloud vault factories and pass multi-provider namespace tutorials.
- The path contract matches `.plan-product/config.json`.

## Dependencies

- [F-00.02](../f-00.02/feature.md)
- [F-01.01](../f-01.01/feature.md)
- [F-01.03](../f-01.03/feature.md)
- [F-02.02](../f-02.02/feature.md)
