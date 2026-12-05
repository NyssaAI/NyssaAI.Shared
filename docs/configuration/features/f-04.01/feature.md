---
id: F-04.01
group: "04"
status: completed
---

# F-04.01 Discover Local Application Manifests & Resolve Broker Policies

## Summary

Check for an owner-protected **Local Application Manifest** beside the running application before consulting the **User Master Manifest**, evaluate global and per-application **Broker Routing Policy** flags, isolate local encryption keys by scope, and allow programmatic inspection and updates of broker policies.

## User Need

Developers and operators need one consistent manifest file format that can run an application against a shared host broker, share settings within a single OS user account, or isolate one product instance into its own local folder without editing the user's master manifest or risking key collisions.

## Conceptual Context

- [C-01: Manifest Discovery & Broker Routing](../../concepts/c-01-manifest-discovery-and-broker-routing.md): defines the 4-step manifest discovery order, broker routing truth table, and keyring isolation boundaries.

## Use Cases

- [UC-04.01.01: Select Local or User Manifest and Evaluate Broker Policy](uc-04.01.01-select-local-or-user-manifest-and-evaluate-broker-policy.md)
- [UC-04.01.02: Isolate Encryption Keys Across Local and Shared Scopes](uc-04.01.02-isolate-encryption-keys-across-local-and-shared-scopes.md)

## Scope

- Checking for an owner-protected **Local Application Manifest** beside the executable before reading the **User Master Manifest**, unless an explicit manifest path is pinned by tests or administrative callers.
- Keeping missing-manifest first-run behavior uniform across workstations and servers by provisioning the **User Master Manifest** in local mode when neither manifest exists and auto-provisioning is enabled.
- Supporting optional manifest-wide broker defaults (`isEnabled` and optional `endpoint`) and optional per-application `useBroker` overrides (`true` or `false`) in the manifest schema.
- Making an application's local directory setting optional when effective broker routing is enabled while preserving any existing directory path when toggling back and forth.
- Isolating OS keyring slots for **Local Application Manifest** instances and same-user **Shared Namespaces** so local sandboxes never overwrite master keys and same-user apps can read shared encrypted entries.
- Extending manifest administration to inspect and atomically update global and per-application broker routing settings.

## Out of Scope

- Transporting configuration operations over host-local IPC to the broker daemon (owned by `F-04.02`).
- Reading or discovering manifests from the current working directory or process environment variables.

## Inputs

- Application identity, installation directory, user profile directory, and optional explicit startup overrides.
- Manifest files containing optional global broker settings and per-application `useBroker` flags.

## Outputs

- Effective manifest selection (explicit, local application, or user master), effective routing decision (local files or broker), resolved keyring slot scope, and atomically updated manifest files when modified through administration calls.

## Acceptance

- Placing a valid owner-protected manifest beside an executable switches that application instance to its local manifest without modifying the user's master manifest; removing it restores user-manifest resolution.
- Turning broker routing on globally routes all unlisted applications to the broker while letting individual applications opt out with `useBroker: false`.
- Leaving global broker routing off keeps local defaults for existing applications while letting individual applications opt in with `useBroker: true`.
- An application running from a local manifest uses an isolated encryption key slot that cannot overwrite the user master manifest key for the same application name.
- Two applications under the same OS user opting into a shared namespace can encrypt and decrypt entries inside that shared namespace consistently.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
- [F-00.02](../f-00.02/feature.md)
- [F-00.03](../f-00.03/feature.md)
- [F-03.04](../f-03.04/feature.md)
