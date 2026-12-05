---
id: C-01
kind: domain-model
status: planned
---

# C-01: Manifest Discovery & Broker Routing

## Summary

Every application using NyssaAI Configuration resolves its settings through a single **Configuration Manifest** (`config-manifest.json`) rather than separate bootstrap files or environment variables. This model defines the exact discovery order between a **Local Application Manifest** and the **User Master Manifest**, the unified first-run behavior when neither exists, and how global and per-application **Broker Routing Policy** settings decide between local files and cross-account broker access.

## Core Model / Stages

1. **Manifest Discovery Precedence:**
   - **Step 1 (Explicit Code Pin):** Automated tests and internal administrative tools that pass an explicit manifest path (or set the **Broker Bypass Guard**) bind directly to that path and skip local discovery.
   - **Step 2 (Local Application Manifest):** When an owner-protected `config-manifest.json` exists beside the running application, that manifest takes precedence for this application instance.
   - **Step 3 (User Master Manifest):** When no local manifest exists, the application reads the current OS user's master manifest.
   - **Step 4 (Unified First-Run Provisioning):** When neither manifest exists on disk yet, both workstations and servers follow one uniform rule: auto-provision the **User Master Manifest** in local mode on first use (unless auto-provisioning is disabled).

2. **Broker Routing Evaluation:**
   - Inside whichever manifest is selected, effective routing is evaluated in order:
     1. If the **Broker Bypass Guard** is active (inside the broker daemon itself), always use local files.
     2. Otherwise, check the application's own `useBroker` override (`true` or `false`).
     3. If omitted, inherit the manifest root `broker.isEnabled` default.
     4. If root `broker` is omitted, default to local files (`false`).

3. **Keyring & Sharing Boundaries:**
   - **Broker Mode:** Decryption, vault access, and cross-account sharing happen inside the broker service under its own OS account and keyring, governed by per-caller rules.
   - **User Master Manifest (Local Mode):** Applications under the same OS user share root vaults and opted-in **Shared Namespaces**, with shared encrypted entries sealed under a dedicated shared keyring slot.
   - **Local Application Manifest (Local Mode):** All namespaces and local encryption keys stay isolated to that application folder so local sandboxes cannot alter or clobber the user's master configuration.

## Invariants & Rules

- **Single Manifest Schema:** Local application manifests and user master manifests share the exact same schema; no secondary bootstrap file format is introduced.
- **No Untrusted Working-Directory or Environment Discovery:** Local manifest lookup checks only the trusted installation directory beside the executable, never the current working directory or environment variables.
- **Fail-Closed Broker Enforcement:** When effective broker routing is enabled and the broker service is unreachable or denies access, startup and operations fail closed without falling back to empty local directories.
- **Preserved Local Directory on Toggle:** When an application enables broker routing, its `configurationDirectory` becomes optional, and any previously recorded directory path is preserved untouched so toggling back to local mode works without data loss.

## Participating Features

- [F-00.02: Configuration Manifest & First-Use Provisioning](../features/f-00.02/feature.md): owns the base manifest schema and first-use provisioning rules.
- [F-00.03: OS Keyring Custody & Address-Bound Local Encryption](../features/f-00.03/feature.md): owns OS keyring custody and FormatVersion 2 local encryption.
- [F-01.03: Application Registration, Startup Pipeline & Test Seams](../features/f-01.03/feature.md): owns the ordered startup pipeline and explicit test seams.
- [F-03.04: Manifest Administration & Programmatic Registry Management](../features/f-03.04/feature.md): owns atomic programmatic inspection and updates of manifest policies.
- [F-04.01: Discover Local Application Manifests & Resolve Broker Policies](../features/f-04.01/feature.md): owns local manifest precedence, global/per-application broker policy evaluation, and scoped keyring slots.
- [F-04.02: Route Configuration Operations Through Local Broker Service](../features/f-04.02/feature.md): owns executing configuration reads and writes through the host broker service with fail-closed enforcement.
