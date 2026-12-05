# Product Feature Progress

| Feature Group | Complete / Total | % Complete |
|----------------|------------------|------------|
| Group 00: Foundation | 3 / 3 | 100% |
| Group 01: Core Product | 3 / 3 | 100% |
| Group 02: Providers, OAuth & Recovery | 4 / 4 | 100% |
| Group 03: Built-in Providers, Caching, Secret Capture & Administration | 4 / 4 | 100% |
| Group 04: Local Manifest Overrides & Broker Routing | 0 / 2 | 0% |
| **Overall** | **14 / 16** | **88%** |

---

## How to Use This Feature Inventory

This document lists product features in intended build order across the NyssaAI Configuration component (`NyssaAI.Configuration` for .NET, `@nyssa-ai/configuration` for TypeScript/Node.js, and `nyssa-ai-configuration` for Python).

* **Feature IDs:** Canonical features use the `F-gg.nn` scheme, where `gg` is the Feature Group (`00` for Foundation) and `nn` is the two-digit feature number.
* **Feature folders:** Each feature owns a folder named with the lowercase feature ID under `docs/configuration/features/`, for example `docs/configuration/features/f-00.01/`.
* **Feature files:** The main feature guide is always `feature.md` inside that folder. Use cases live beside it as `uc-gg.nn.uu-short-slug.md`.
* **Status:** An item is marked `complete` only when the capability is implemented, documented, and verified across all targeted monorepo configuration packages (`.NET`, `TypeScript/Node.js`, and `Python`).
* **Phases:** Features are grouped into Foundation (Phase 0), Core Product (Phase 1), External Providers, OAuth & Recovery (Phase 2), and Built-in Providers, Caching, Secret Capture & Administration (Phase 3).

---

## Feature Checklist Summary

* [x] F-00.01: Protected File System & Cross-Process Locking
* [x] F-00.02: Configuration Manifest & First-Use Provisioning
* [x] F-00.03: OS Keyring Custody & Address-Bound Local Encryption
* [x] F-01.01: Namespace Document Store & Core Value Operations
* [x] F-01.02: Typed DTO Serialization & Namespace Replacement/Merge
* [x] F-01.03: Application Registration, Startup Pipeline & Test Seams
* [x] F-02.01: Provider Migration (`MoveAsync`)
* [x] F-02.02: Interactive OAuth Sign-In & Automatic Token Refresh
* [x] F-02.03: Cloud Key Vault Adaptation
* [x] F-02.04: Guarded Two-Phase Recovery
* [x] F-03.01: Bitwarden Secrets Manager (`bws`) Vault Provider
* [x] F-03.02: Configurable Cloud Vault Secret Caching
* [x] F-03.03: Out-of-Band Secret Capture
* [x] F-03.04: Manifest Administration & Programmatic Registry Management
* [ ] F-04.01: Discover Local Application Manifests & Resolve Broker Policies
* [ ] F-04.02: Route Configuration Operations Through Local Broker Service

## Feature Inventory

### Group 00: Foundation

**F-00.01: Protected File System & Cross-Process Locking**  
Enforces restrictive directory and file permissions (`0700`/`0600` on POSIX, owner/SYSTEM/Administrators DACLs on Windows), verifies private files for secret-bearing manifests, publishes files atomically via temporary files, and coordinates concurrent access through cross-process `.lock` files with exponential backoff.  
[Feature Guide: Protected File System & Cross-Process Locking](features/f-00.01/feature.md)

**F-00.02: Configuration Manifest & First-Use Provisioning**  
Reads, validates, and atomically provisions application sections in `~/.nyssa-ai/config-manifest.json` (or a custom manifest path), resolves canonical configuration directories, supports root-level `keyVaults` with mandatory FormatVersion 2 AES-256-GCM encrypted `ManifestSecretEnvelope` bootstrap secrets under `nyssa-ai-configuration/_manifest`, supports per-application opt-in to root-registered shared namespace files, and applies operator overrides for lock timeouts and cloud key vaults.  
[Feature Guide: Configuration Manifest & First-Use Provisioning](features/f-00.02/feature.md)

**F-00.03: OS Keyring Custody & Address-Bound Local Encryption**  
Manages the application's 256-bit local protection key in the platform credential store (`IKeyring` for Windows Credential Manager, macOS Keychain, and Linux `systemd-creds` encrypted credentials via `KeyringSystemdCreds`) without overwriting keys on transient errors, and seals/opens `"aesLocal"` entries using FormatVersion 2 AES-256-GCM bound to `(namespace, key)` AAD.  
[Feature Guide: OS Keyring Custody & Address-Bound Local Encryption](features/f-00.03/feature.md)

### Group 01: Core Product

**F-01.01: Namespace Document Store & Core Value Operations**  
Persists `<namespace>.json` documents using compact `ConfigurationValue` envelopes and provides `GetAsync`, `SetAsync`, `RemoveAsync`, ordinal `ListAsync`, and non-decrypting `ListEntryMetadataAsync` (`listEntryMetadata` / `list_entry_metadata` returning `ConfigurationEntryMetadata`) with provider immutability on update and `ConfigurationRemoval.RemoteValueRemains` retention reporting.  
[Feature Guide: Namespace Document Store & Core Value Operations](features/f-01.01/feature.md)

**F-01.02: Typed DTO Serialization & Namespace Replacement/Merge**  
Provides keyed DTO serialization (`GetAsAsync<T>(ns, key)`, `SetAsAsync<T>(ns, key, value)`), whole-namespace property decomposition (`GetAsAsync<T>(ns)`, `SetAsAsync<T>(ns, value)`), shallow partial namespace updates (`MergeSettingsAsync<T>(ns, value)`), typed string encoding preservation, and legacy `namespaceSettings` migration.  
[Feature Guide: Typed DTO Serialization & Namespace Replacement/Merge](features/f-01.02/feature.md)

**F-01.03: Application Registration, Startup Pipeline & Test Seams**  
Composes the configuration client (`AddNyssaConfiguration` / `ConfigurationClient.create`) across `.NET`, `TypeScript/Node.js`, and `Python` using the unified `Result` contract (`NyssaAI.Result` / `@nyssa-ai/result` / `nyssa-ai-result`), resolves default application identity, supports non-provisioning bootstrap (`BootstrapOptions.AutoProvisionApplication`), runs the ordered startup initialization pipeline, and exposes dependency-injection seams for `IKeyring`, `IBrowserLauncher`, clock/time providers, HTTP clients, and vault factories.  
[Feature Guide: Application Registration, Startup Pipeline & Test Seams](features/f-01.03/feature.md)

### Group 02: Providers, OAuth & Recovery

**F-02.01: Provider Migration (`MoveAsync`)**  
Migrates an existing configuration entry across plaintext, `"aesLocal"`, and cloud vault providers by writing to the destination provider before erasing from the source provider and reporting `ConfigurationMove.SourceWithdrawn`.  
[Feature Guide: Provider Migration (`MoveAsync`)](features/f-02.01/feature.md)

**F-02.02: Interactive OAuth Sign-In & Automatic Token Refresh**  
Implements `IConfigurationExtensions` (`AuthorizeAsync`, `AuthorizeProviderAsync`, `ReauthorizeAsync`) using HTTPS PKCE loopback flows with interactive CLI URL output and manual browser fallback when `IBrowserLauncher` fails, stores self-describing encrypted `OAuthToken` credentials under `"oauth"`, refreshes tokens under namespace locks within a 5-minute expiry skew, retains rotated grants in memory if local publication fails, and marks revoked grants with `reauth_required`.  
[Feature Guide: Interactive OAuth Sign-In & Automatic Token Refresh](features/f-02.02/feature.md)

**F-02.03: Cloud Key Vault Adaptation**  
Adapts external secret vaults (`ICloudKeyVaultFactory` and `ICloudKeyVault`) into configuration providers storing local `ConfigurationPointer` entries, layers root manifest `keyVaults` with programmatic `VaultOptions`, supplies `IAccessTokenSource` for OAuth-backed vaults, delivers static manifest secrets, and blocks circular credential dependencies (`CircularCredential`). Concrete built-in providers and caching are owned by `F-03.01` and `F-03.02`.  
[Feature Guide: Cloud Key Vault Adaptation](features/f-02.03/feature.md)

**F-02.04: Guarded Two-Phase Recovery**  
Captures deterministic per-step progress (`ConfigurationOperationProgress`) when `MoveAsync`, namespace `SetAsAsync`, or `MergeSettingsAsync` fails mid-flight, issues HKDF-encrypted/authenticated `ConfigurationRecoveryHandle` tokens (`Export`/`Import`), and reconciles/completes unfinished work via `RecoverAsync` and `ICloudKeyVaultRecovery`.  
[Feature Guide: Guarded Two-Phase Recovery](features/f-02.04/feature.md)

### Group 03: Built-in Providers, Caching, Secret Capture & Administration

**F-03.01: Bitwarden Secrets Manager (`bws`) Vault Provider**  
Provides the built-in `bitwarden` cloud key vault adapter (`CloudKeyVaultBitwarden` / `VaultProviderBitwarden` and `CloudKeyVaultFactoryBitwarden`) backed by the `bws` CLI across `.NET`, `TypeScript/Node.js`, and `Python`, including inline-value `bws secret list` read optimization, sibling secret pre-warming, metadata-only secret listing (`ListSecretsAsync` returning `VaultSecretMetadata`), and `ICloudKeyVaultRecovery` support.  
[Feature Guide: Bitwarden Secrets Manager (bws) Vault Provider](features/f-03.01/feature.md)

**F-03.02: Configurable Cloud Vault Secret Caching**  
Wraps cloud key vault adapters with a pluggable caching decorator (`ISecretCache` / `SecretCache`, `SecretCacheInMemory`, and `CloudKeyVaultCaching` / `VaultProviderCaching`) governed by `cacheTTLSeconds` (default 60s), supporting sibling pre-warming, explicit maintainer cache eviction (`ClearCache` / `clearCache` / `clear_cache`), and automatic invalidation on write, remove, and two-phase recovery mutations.  
[Feature Guide: Configurable Cloud Vault Secret Caching](features/f-03.02/feature.md)

**F-03.03: Out-of-Band Secret Capture**  
Implements `IConfigurationSecretWriter` (`CaptureSecretAsync` / `captureSecret` / `capture_secret`) so applications and AI agents can collect sensitive values out-of-band via `AdaptiveSecretInputProvider`, `LoopbackSecretInputProvider`, or `CliSecretInputProvider`, supporting caller-forced vs. user-selectable non-plaintext storage providers with confirmation validation and returning a metadata-only `SecretReceipt`.  
[Feature Guide: Out-of-Band Secret Capture](features/f-03.03/feature.md)

**F-03.04: Manifest Administration & Programmatic Registry Management**  
Exposes `ConfigurationManifestAdmin` across `.NET`, `TypeScript/Node.js`, and `Python` for atomic, sidecar-locked inspection (`ReadManifest`), manifest health diagnostics (`CheckHealth` / `ManifestHealthReport`), application registration and removal (`SetApplication`, `RemoveApplication`), path-free shared namespace promotion and cleanup (`ShareNamespace`, `UnshareNamespace` alongside low-level `RegisterSharedNamespace` / `AttachSharedNamespace`), root vault management, and metadata-only vault scanning (`ScanVaultAsync`), returning redacted `ManifestSnapshot` models and encrypting vault bootstrap secrets under the `_manifest` keyring key.  
[Feature Guide: Manifest Administration & Programmatic Registry Management](features/f-03.04/feature.md)

### Group 04: Local Manifest Overrides & Broker Routing

**F-04.01: Discover Local Application Manifests & Resolve Broker Policies**  
Check for an owner-protected Local Application Manifest beside the running application before consulting the User Master Manifest, evaluate global and per-application Broker Routing Policy flags, isolate local encryption keys by scope, and manage broker policies through manifest administration.  
[Feature Guide: Discover Local Application Manifests & Resolve Broker Policies](features/f-04.01/feature.md)

**F-04.02: Route Configuration Operations Through Local Broker Service**  
Execute configuration reads, listings, metadata lookups, writes, namespace replacements, partial merges, removals, provider moves, and guarded recovery through the host's local configuration broker behind the unchanged configuration client interface across all supported runtimes, failing closed when unreachable or unauthorized.  
[Feature Guide: Route Configuration Operations Through Local Broker Service](features/f-04.02/feature.md)
