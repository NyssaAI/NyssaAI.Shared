# Development Plan

This document lists delivery steps in build order for `NyssaAI.Configuration` (`.NET`), `@nyssa-ai/configuration` (`TypeScript / Node.js`), and `nyssa-ai-configuration` (`Python`). [features.md](../features.md) owns the user-facing feature catalog and status, [concepts/](../concepts/c-01-manifest-discovery-and-broker-routing.md) owns domain models, [GLOSSARY.md](../GLOSSARY.md) owns Ubiquitous Language, and [tech-stack.md](../tech-stack.md) owns technology context.

---

## Steps

### Phase 01: Core Configuration, Providers, OAuth, Recovery & Administration (Shipped v0.11.0)

- [x] DP-01.01: Align protected file system checks, private-file verification, and cross-process locking across .NET, TypeScript, and Python ([F-00.01](../features/f-00.01/feature.md))
- [x] DP-01.02: Enforce full manifest v1 parity including relative path resolution, private-file secret checks, root key vaults, and shared namespace files ([F-00.02](../features/f-00.02/feature.md), after: DP-01.01)
- [x] DP-01.03: Verify OS keyring three-way status custody and FormatVersion 2 AES-256-GCM cross-language wire compatibility ([F-00.03](../features/f-00.03/feature.md), after: DP-01.01)
- [x] DP-01.04: Complete core namespace store operations, compact JSON envelopes, metadata listing, and `ConfigurationRemoval` retention reporting ([F-01.01](../features/f-01.01/feature.md), after: DP-01.02, DP-01.03)
- [x] DP-01.05: Implement whole-namespace DTO replacement, `MergeSettingsAsync`, typed string metadata, and legacy `namespaceSettings` migration ([F-01.02](../features/f-01.02/feature.md), after: DP-01.04)
- [x] DP-01.06: Align client startup pipeline, option defaults, `AutoProvisionApplication`, and test substitution seams ([F-01.03](../features/f-01.03/feature.md), after: DP-01.05)
- [x] DP-01.07: Deliver provider migration (`MoveAsync`) with destination-first write and `SourceWithdrawn` reporting ([F-02.01](../features/f-02.01/feature.md), after: DP-01.05)
- [x] DP-01.08: Implement interactive PKCE OAuth authorization (`IConfigurationExtensions`) and locked token refresh (`OAuthTokenProvider`) ([F-02.02](../features/f-02.02/feature.md), after: DP-01.06)
- [x] DP-01.09: Implement pluggable Cloud Key Vault adaptation, Bitwarden provider, secret caching, and out-of-band secret capture ([F-02.03](../features/f-02.03/feature.md), after: DP-01.07, DP-01.08)
- [x] DP-01.10: Implement guarded two-phase recovery (`RecoverAsync`) and programmatic manifest administration (`ConfigurationManifestAdmin`) ([F-02.04](../features/f-02.04/feature.md), after: DP-01.07, DP-01.09)

### Phase 02: Local Application Manifest Precedence & Broker IPC Client

- [ ] DP-02.01: Implement Local Application Manifest discovery, root `broker` policy, per-app `useBroker` override, and admin helpers ([UC-04.01.01](../features/f-04.01/uc-04.01.01-select-local-or-user-manifest-and-evaluate-broker-policy.md), after: DP-01.10)
    - Rationale: Establishes the single-manifest discovery ladder (`explicit -> <runtimeRoot>/.nyssa-ai/config-manifest.json -> ~/.nyssa-ai/config-manifest.json`) and effective broker routing formula before introducing the Broker IPC client.
    - Concepts: Enforces [C-01: Manifest Discovery & Broker Routing](../concepts/c-01-manifest-discovery-and-broker-routing.md) and the schema in `docs/specs/config/README.md`.
    - Gotchas: Never read `cwd` or environment variables; run `DirectorySafety.VerifyFile` on local manifests; allow omitted `configurationDirectory` when effective `useBroker == true` while preserving existing paths on disk; honor `BootstrapOptions.BypassBroker` and `AllowLocalManifestDiscovery`.
    - Verify: run unit and tutorial tests across `.NET`, `TypeScript`, and `Python` verifying local manifest override, removal fallback, global `broker.isEnabled` + per-app `useBroker` truth table, and `ConfigurationManifestAdmin` broker policy mutations.
- [ ] DP-02.02: Implement scoped keyring slots for Local Application Manifests and same-user Shared Namespaces ([UC-04.01.02](../features/f-04.01/uc-04.01.02-isolate-encryption-keys-across-local-and-shared-scopes.md), after: DP-02.01)
    - Rationale: Prevents local isolated sandboxes from overwriting user master keys and enables two same-user apps to decrypt `aesLocal` entries inside registered `sharedNamespaces`.
    - Concepts: Enforces keyring slot boundaries in [C-01: Manifest Discovery & Broker Routing](../concepts/c-01-manifest-discovery-and-broker-routing.md) and `docs/specs/config/README.md`.
    - Gotchas: Existing user-manifest private app keys must remain backward-compatible at `(<ApplicationName>, "configuration-key")`; local manifests use `configuration-key@local:<hash>` and shared namespaces use `("nyssa-ai-configuration", "_shared/<namespace>")`.
    - Verify: run encryption and shared-namespace unit/tutorial suites across `.NET`, `TypeScript`, and `Python` confirming key isolation and cross-app same-user decryption.
- [ ] DP-02.03: Implement Native AOT Broker IPC `IConfiguration` client across .NET, TypeScript, and Python ([UC-04.02.01](../features/f-04.02/uc-04.02.01-read-and-update-namespaces-through-local-broker.md), after: DP-02.01)
    - Rationale: Enables least-privilege OS service accounts to execute all `IConfiguration` operations across OS user boundaries through `nyssa-config` without changing application code.
    - Concepts: Implements Section 6 (`mode: "config"`) in `docs/specs/config/README.md` and [C-01: Manifest Discovery & Broker Routing](../concepts/c-01-manifest-discovery-and-broker-routing.md).
    - Gotchas: Use source-generated `JsonSerializerContext` in `.NET` for Native AOT; support Unix Domain Sockets (Linux/macOS) and Named Pipes (Windows); never log secret payloads.
    - Verify: run Broker IPC client unit and mock-socket integration tests across `.NET`, `TypeScript`, and `Python` covering `list`, `listMetadata`, `get`, `getNamespace`, `set`, `setNamespace`, `mergeNamespace`, `remove`, `move`, and `recover`.
- [ ] DP-02.04: Enforce fail-closed Broker error mapping and Native AOT / `dev-standards` verification ([UC-04.02.02](../features/f-04.02/uc-04.02.02-fail-closed-on-unreachable-or-unauthorized-broker.md), after: DP-02.03)
    - Rationale: Guarantees that unreachable or unauthorized broker calls never silently create split-brain local directories and that all three runtimes pass `dev-standards` and AOT checks.
    - Concepts: Enforces fail-closed invariants in [C-01: Manifest Discovery & Broker Routing](../concepts/c-01-manifest-discovery-and-broker-routing.md).
    - Gotchas: Map socket/pipe connection errors and timeouts to `ErrorCategory.Unavailable` and broker denials to `ErrorCategory.Forbidden` without leaking secret existence.
    - Verify: run `./scripts/run-tests.ps1`, `python .nyssa-ai/dev-standards/csharp/scripts/check_adoption.py . --run`, TypeScript/Python test suites, and `verify-packages.ps1`.
