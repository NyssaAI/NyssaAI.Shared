# Product Feature Progress

| Delivery Phase | Complete / Total | % Complete |
|----------------|------------------|------------|
| Phase 0 - Foundation | 3 / 3 | 100% |
| Phase 1 - Core Product | 3 / 3 | 100% |
| Phase 2 - Providers, OAuth & Recovery | 4 / 4 | 100% |
| Phase 3 - Built-in Providers, Caching, Secret Capture & Administration | 4 / 4 | 100% |
| **Overall** | 14 / 14 | 100% |

---

## How to Use This Feature Inventory

This document lists product features in intended build order across the NyssaAI Configuration component (`NyssaAI.Configuration` for .NET, `@nyssa-ai/configuration` for TypeScript/Node.js, and `nyssa-ai-configuration` for Python).

* **Feature IDs:** Canonical features use the `F-Nxx` scheme, where `N` is the delivery phase and `xx` is the two-digit feature number.
* **Feature folders:** Each feature owns a folder named with the lowercase feature ID under `docs/configuration/features/`, for example `docs/configuration/features/f-001/`.
* **Feature files:** The main feature guide is always `feature.md` inside that folder. Use cases live beside it as `uc-001-short-slug.md`.
* **Status:** An item is marked `complete` only when the capability is implemented, documented, and verified across all targeted monorepo configuration packages (`.NET`, `TypeScript/Node.js`, and `Python`).
* **Phases:** Features are grouped into Foundation (Phase 0), Core Product (Phase 1), External Providers, OAuth & Recovery (Phase 2), and Built-in Providers, Caching, Secret Capture & Administration (Phase 3).

---

## Feature Checklist Summary

* [x] F-001: Protected File System & Cross-Process Locking
* [x] F-002: Configuration Manifest & First-Use Provisioning
* [x] F-003: OS Keyring Custody & Address-Bound Local Encryption
* [x] F-101: Namespace Document Store & Core Value Operations
* [x] F-102: Typed DTO Serialization & Namespace Replacement/Merge
* [x] F-103: Application Registration, Startup Pipeline & Test Seams
* [x] F-201: Provider Migration (`MoveAsync`)
* [x] F-202: Interactive OAuth Sign-In & Automatic Token Refresh
* [x] F-203: Cloud Key Vault Adaptation
* [x] F-204: Guarded Two-Phase Recovery
* [x] F-301: Bitwarden Secrets Manager (`bws`) Vault Provider
* [x] F-302: Configurable Cloud Vault Secret Caching
* [x] F-303: Out-of-Band Secret Capture
* [x] F-304: Manifest Administration & Programmatic Registry Management

## Feature Inventory

### Phase 0 - Foundation

**F-001: Protected File System & Cross-Process Locking**  
Enforces restrictive directory and file permissions (`0700`/`0600` on POSIX, owner/SYSTEM/Administrators DACLs on Windows), verifies private files for secret-bearing manifests, publishes files atomically via temporary files, and coordinates concurrent access through cross-process `.lock` files with exponential backoff.  
[Feature Guide: Protected File System & Cross-Process Locking](features/f-001/feature.md)

**F-002: Configuration Manifest & First-Use Provisioning**  
Reads, validates, and atomically provisions application sections in `~/.nyssa-ai/config-manifest.json` (or a custom manifest path), resolves canonical configuration directories, supports root-level `keyVaults` with mandatory FormatVersion 2 AES-256-GCM encrypted `ManifestSecretEnvelope` bootstrap secrets under `nyssa-ai-configuration/_manifest`, supports per-application opt-in to root-registered shared namespace files, and applies operator overrides for lock timeouts and cloud key vaults.  
[Feature Guide: Configuration Manifest & First-Use Provisioning](features/f-002/feature.md)

**F-003: OS Keyring Custody & Address-Bound Local Encryption**  
Manages the application's 256-bit local protection key in the platform credential store (`IKeyring` for Windows Credential Manager, macOS Keychain, and Linux `systemd-creds` encrypted credentials via `KeyringSystemdCreds`) without overwriting keys on transient errors, and seals/opens `"aesLocal"` entries using FormatVersion 2 AES-256-GCM bound to `(namespace, key)` AAD.  
[Feature Guide: OS Keyring Custody & Address-Bound Local Encryption](features/f-003/feature.md)

### Phase 1 - Core Product

**F-101: Namespace Document Store & Core Value Operations**  
Persists `<namespace>.json` documents using compact `ConfigurationValue` envelopes and provides `GetAsync`, `SetAsync`, `RemoveAsync`, ordinal `ListAsync`, and non-decrypting `ListEntryMetadataAsync` (`listEntryMetadata` / `list_entry_metadata` returning `ConfigurationEntryMetadata`) with provider immutability on update and `ConfigurationRemoval.RemoteValueRemains` retention reporting.  
[Feature Guide: Namespace Document Store & Core Value Operations](features/f-101/feature.md)

**F-102: Typed DTO Serialization & Namespace Replacement/Merge**  
Provides keyed DTO serialization (`GetAsAsync<T>(ns, key)`, `SetAsAsync<T>(ns, key, value)`), whole-namespace property decomposition (`GetAsAsync<T>(ns)`, `SetAsAsync<T>(ns, value)`), shallow partial namespace updates (`MergeSettingsAsync<T>(ns, value)`), typed string encoding preservation, and legacy `namespaceSettings` migration.  
[Feature Guide: Typed DTO Serialization & Namespace Replacement/Merge](features/f-102/feature.md)

**F-103: Application Registration, Startup Pipeline & Test Seams**  
Composes the configuration client (`AddNyssaConfiguration` / `ConfigurationClient.create`) across `.NET`, `TypeScript/Node.js`, and `Python` using the unified `Result` contract (`NyssaAI.Result` / `@nyssa-ai/result` / `nyssa-ai-result`), resolves default application identity, supports non-provisioning bootstrap (`BootstrapOptions.AutoProvisionApplication`), runs the ordered startup initialization pipeline, and exposes dependency-injection seams for `IKeyring`, `IBrowserLauncher`, clock/time providers, HTTP clients, and vault factories.  
[Feature Guide: Application Registration, Startup Pipeline & Test Seams](features/f-103/feature.md)

### Phase 2 - Providers, OAuth & Recovery

**F-201: Provider Migration (`MoveAsync`)**  
Migrates an existing configuration entry across plaintext, `"aesLocal"`, and cloud vault providers by writing to the destination provider before erasing from the source provider and reporting `ConfigurationMove.SourceWithdrawn`.  
[Feature Guide: Provider Migration (`MoveAsync`)](features/f-201/feature.md)

**F-202: Interactive OAuth Sign-In & Automatic Token Refresh**  
Implements `IConfigurationExtensions` (`AuthorizeAsync`, `AuthorizeProviderAsync`, `ReauthorizeAsync`) using HTTPS PKCE loopback flows with interactive CLI URL output and manual browser fallback when `IBrowserLauncher` fails, stores self-describing encrypted `OAuthToken` credentials under `"oauth"`, refreshes tokens under namespace locks within a 5-minute expiry skew, retains rotated grants in memory if local publication fails, and marks revoked grants with `reauth_required`.  
[Feature Guide: Interactive OAuth Sign-In & Automatic Token Refresh](features/f-202/feature.md)

**F-203: Cloud Key Vault Adaptation**  
Adapts external secret vaults (`ICloudKeyVaultFactory` and `ICloudKeyVault`) into configuration providers storing local `ConfigurationPointer` entries, layers root manifest `keyVaults` with programmatic `VaultOptions`, supplies `IAccessTokenSource` for OAuth-backed vaults, delivers static manifest secrets, and blocks circular credential dependencies (`CircularCredential`). Concrete built-in providers and caching are owned by `F-301` and `F-302`.  
[Feature Guide: Cloud Key Vault Adaptation](features/f-203/feature.md)

**F-204: Guarded Two-Phase Recovery**  
Captures deterministic per-step progress (`ConfigurationOperationProgress`) when `MoveAsync`, namespace `SetAsAsync`, or `MergeSettingsAsync` fails mid-flight, issues HKDF-encrypted/authenticated `ConfigurationRecoveryHandle` tokens (`Export`/`Import`), and reconciles/completes unfinished work via `RecoverAsync` and `ICloudKeyVaultRecovery`.  
[Feature Guide: Guarded Two-Phase Recovery](features/f-204/feature.md)

### Phase 3 - Built-in Providers, Caching, Secret Capture & Administration

**F-301: Bitwarden Secrets Manager (`bws`) Vault Provider**  
Provides the built-in `bitwarden` cloud key vault adapter (`CloudKeyVaultBitwarden` / `VaultProviderBitwarden` and `CloudKeyVaultFactoryBitwarden`) backed by the `bws` CLI across `.NET`, `TypeScript/Node.js`, and `Python`, including inline-value `bws secret list` read optimization, sibling secret pre-warming, metadata-only secret listing (`ListSecretsAsync` returning `VaultSecretMetadata`), and `ICloudKeyVaultRecovery` support.  
[Feature Guide: Bitwarden Secrets Manager (bws) Vault Provider](features/f-301/feature.md)

**F-302: Configurable Cloud Vault Secret Caching**  
Wraps cloud key vault adapters with a pluggable caching decorator (`ISecretCache` / `SecretCache`, `SecretCacheInMemory`, and `CloudKeyVaultCaching` / `VaultProviderCaching`) governed by `cacheTTLSeconds` (default 60s), supporting sibling pre-warming, explicit maintainer cache eviction (`ClearCache` / `clearCache` / `clear_cache`), and automatic invalidation on write, remove, and two-phase recovery mutations.  
[Feature Guide: Configurable Cloud Vault Secret Caching](features/f-302/feature.md)

**F-303: Out-of-Band Secret Capture**  
Implements `IConfigurationSecretWriter` (`CaptureSecretAsync` / `captureSecret` / `capture_secret`) so applications and AI agents can collect sensitive values out-of-band via `AdaptiveSecretInputProvider`, `LoopbackSecretInputProvider`, or `CliSecretInputProvider`, supporting caller-forced vs. user-selectable non-plaintext storage providers with confirmation validation and returning a metadata-only `SecretReceipt`.  
[Feature Guide: Out-of-Band Secret Capture](features/f-303/feature.md)

**F-304: Manifest Administration & Programmatic Registry Management**  
Exposes `ConfigurationManifestAdmin` across `.NET`, `TypeScript/Node.js`, and `Python` for atomic, sidecar-locked inspection (`ReadManifest`), manifest health diagnostics (`CheckHealth` / `ManifestHealthReport`), application registration and removal (`SetApplication`, `RemoveApplication`), path-free shared namespace promotion and cleanup (`ShareNamespace`, `UnshareNamespace` alongside low-level `RegisterSharedNamespace` / `AttachSharedNamespace`), root vault management, and metadata-only vault scanning (`ScanVaultAsync`), returning redacted `ManifestSnapshot` models and encrypting vault bootstrap secrets under the `_manifest` keyring key.  
[Feature Guide: Manifest Administration & Programmatic Registry Management](features/f-304/feature.md)
