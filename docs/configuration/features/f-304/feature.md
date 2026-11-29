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
  - `InspectAsync` (`inspect` / `inspect`): returns a read-only `ManifestSnapshot` (`Applications`, `KeyVaults`, `NamespaceRegistry`) using `ManifestApplicationInfo`, `ManifestVaultInfo`, and `ManifestNamespaceInfo` without exposing raw vault secret values.
  - `SetVaultAsync` / `RemoveVaultAsync` (`setVault` / `removeVault`, `set_vault` / `remove_vault`): atomically adds, updates, or removes root `keyVaults` entries, encrypting any provided vault bootstrap secrets into FormatVersion 2 AES-256-GCM `ManifestSecretEnvelope` entries under the `_manifest` keyring key (`nyssa-ai-configuration/_manifest`).
  - `RegisterNamespaceAsync` / `UnregisterNamespaceAsync` (`registerNamespace` / `unregisterNamespace`, `register_namespace` / `unregister_namespace`): manages root `namespaceRegistry` entries, enforcing namespace identifier validation (including rejecting trailing dots) and refusing to unregister a namespace still referenced by any application's `sharedNamespaces`.
  - `EnableSharedNamespaceAsync` / `DisableSharedNamespaceAsync` (`enableSharedNamespace` / `disableSharedNamespace`, `enable_shared_namespace` / `disable_shared_namespace`): toggles per-application `sharedNamespaces` opt-in against registered namespaces.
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
