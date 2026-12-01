---
id: F-304
phase: 3
status: complete
---

# F-304 Manifest Administration & Programmatic Registry Management

## Summary

Exposes `ConfigurationManifestAdmin` across `.NET`, `TypeScript/Node.js`, and `Python` for atomic, sidecar-locked inspection and mutation of `config-manifest.json`, including root `keyVaults` management with encrypted bootstrap secrets, root `namespaceRegistry` registration, and per-application `sharedNamespaces` opt-in/opt-out.

## User Need

Configuration CLIs, setup wizards, and administrative tools need a safe, programmatic API to inspect registered applications, vaults, and shared namespaces and to mutate `config-manifest.json` atomically without hand-editing JSON or risking plaintext vault secret leaks.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented unit and tutorial coverage lives in `ConfigurationManifestAdminTests.cs`, `ConfigurationManifestAdmin.test.ts`, `ManifestAdmin.usecase.test.ts`, `test_manifest_admin.py`, and `test_manifest_admin_tutorials.py`.

## Scope

- `ConfigurationManifestAdmin` across `.NET`, `TypeScript/Node.js`, and `Python` exposing:
  - `ReadManifest` / `InspectAsync` (`inspect` / `inspect`): returns a read-only `ManifestSnapshot` (`Applications`, `KeyVaults`, `NamespaceRegistry`) using `ManifestApplicationInfo`, `ManifestVaultInfo`, and `ManifestNamespaceInfo` without exposing raw vault secret values.
  - `CheckHealth` (`checkHealth` / `check_health`): inspects manifest existence, private-file permissions (`0600` / protected DACL), readability, and counts into a `ManifestHealthReport`.
  - `SetApplication` / `RemoveApplication` (`setApplication` / `removeApplication`, `set_application` / `remove_application`): atomically provisions, updates, or removes application sections while preserving existing shared namespaces/settings and pruning unreferenced `namespaceRegistry` entries without deleting `.json` files on disk.
  - `ShareNamespace` / `UnshareNamespace` (`shareNamespace` / `unshareNamespace`, `share_namespace` / `unshare_namespace`): manages path-free `shared/<namespace>.json` namespace sharing, optionally promoting an existing application-owned `<namespace>.json` file with private permissions and garbage-collecting `namespaceRegistry` entries when unshared by the last application.
  - `SetVaultAsync` / `RemoveVaultAsync` (`setVault` / `removeVault`, `set_vault` / `remove_vault`) and `ScanVaultAsync` (`scanVault` / `scan_vault`): atomically manages root `keyVaults` entries with FormatVersion 2 AES-256-GCM `ManifestSecretEnvelope` secrets under `nyssa-ai-configuration/_manifest`, and lists metadata-only `VaultSecretMetadata` entries from named vaults without exposing bootstrap tokens or secret values.
  - `RegisterSharedNamespace` / `AttachSharedNamespace` (`registerNamespace` / `unregisterNamespace`, `enableSharedNamespace` / `disableSharedNamespace`): low-level root `namespaceRegistry` and per-application `sharedNamespaces` controls.
- Coordinates all mutations under the sidecar `<manifest>.lock` file (`F-001`) and atomic temporary-file replacement while preserving unrelated manifest sections.

## Out of Scope

- Reading or writing `<namespace>.json` entry values directly (owned by `F-101`).
- Runtime application startup and provider instantiation (owned by `F-103` and `F-203`).

## Inputs

- Manifest file path (default `~/.nyssa-ai/config-manifest.json`), optional `IKeyring` / `manifestKeyring` seam, and vault/namespace/application parameters.

## Outputs

- Redacted `ManifestSnapshot` from inspection calls.
- Atomically updated `config-manifest.json` on disk with encrypted `ManifestSecretEnvelope` vault secrets and validated registry/shared-namespace mappings.

## Acceptance

- `InspectAsync` returns accurate application, vault (with secret key names only, never secret values), and namespace registry snapshots.
- `SetVaultAsync` encrypts vault bootstrap secrets under `nyssa-ai-configuration/_manifest` and never writes plaintext secrets to `config-manifest.json`.
- `UnregisterNamespaceAsync` fails with a conflict/validation error if any application still lists that namespace in `sharedNamespaces`.
- Trailing-dot namespace names and invalid paths are rejected consistently across `.NET`, `TypeScript/Node.js`, and `Python`.
- All unit and tutorial tests pass across `.NET`, `TypeScript/Node.js`, and `Python`.

## Dependencies

- [F-001](../../features/f-001/feature.md)
- [F-002](../../features/f-002/feature.md)
- [F-003](../../features/f-003/feature.md)
