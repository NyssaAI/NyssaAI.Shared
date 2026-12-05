---
id: F-04.02
group: "04"
status: completed
---

# F-04.02 Route Configuration Operations Through Local Broker Service

## Summary

Execute configuration reads, listings, metadata lookups, writes, namespace replacements, partial merges, removals, provider moves, and guarded recovery through the host's local configuration broker behind the unchanged configuration client interface across all supported runtimes.

## User Need

Services running under dedicated least-privilege OS accounts need to read shared and product-specific settings and decrypted secrets from the host configuration broker without weakening OS file permissions or changing any application-level configuration code.

## Conceptual Context

- [C-01: Manifest Discovery & Broker Routing](../../concepts/c-01-manifest-discovery-and-broker-routing.md): defines when startup selects broker routing and how the broker bypass guard prevents self-recursion.

## Use Cases

- [UC-04.02.01: Read and Update Namespaces Through Local Broker](uc-04.02.01-read-and-update-namespaces-through-local-broker.md)
- [UC-04.02.02: Fail Closed on Unreachable or Unauthorized Broker](uc-04.02.02-fail-closed-on-unreachable-or-unauthorized-broker.md)

## Scope

- Routing all standard configuration client operations (read, write, list, metadata list, typed DTO read/write/merge, remove, provider move, and recovery) to the host configuration broker when effective broker routing is enabled.
- Preserving the exact same caller-facing configuration interface and error categories as local file mode so consuming services require zero code changes when switching modes.
- Providing an internal **Broker Bypass Guard** so the configuration broker daemon itself always opens its backing manifest directly without calling back into its own endpoint.
- Failing closed with clear availability or permission errors when the broker service is offline, times out, or denies the calling process.

## Out of Scope

- Interactive browser sign-in or terminal secret capture prompts inside background services (those remain local CLI operations).
- Implementing the broker daemon's whitelist policy engine or audit log storage (owned by `NyssaAI.Configuration.Broker`).

## Inputs

- Resolved application identity, target namespace and key parameters, optional broker endpoint override, and caller configuration payloads.

## Outputs

- Resolved plaintext settings, decrypted secret values, metadata lists, structured removal/move/recovery outcomes, or categorized error responses when denied or unavailable.

## Acceptance

- An application running under a separate OS account reads shared and app-owned namespaces through the broker using the exact same configuration client calls as local mode.
- The broker daemon itself opens its backing store with the bypass guard enabled and never loops back into its own endpoint even when global broker routing is enabled in the manifest.
- Stopping the broker or revoking the calling process's grant causes operations to fail closed with clear `Unavailable` or `Forbidden` errors rather than falling back to local files.

## Dependencies

- [F-01.01](../f-01.01/feature.md)
- [F-01.02](../f-01.02/feature.md)
- [F-01.03](../f-01.03/feature.md)
- [F-04.01](../f-04.01/feature.md)
