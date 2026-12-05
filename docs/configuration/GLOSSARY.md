# Ubiquitous Language Glossary

> [!IMPORTANT] Scope Directive
> Authoritative Ubiquitous Language for `NyssaAI.Configuration` across `.NET`, `TypeScript / Node.js`, and `Python`. All product planning documents, engineering plans, source code, and tests must use these canonical domain terms and avoid banned synonyms.

## Canonical Domain Terms

| Canonical Term | Code / Config Form | Definition & Boundary |
| :--- | :--- | :--- |
| **Configuration Manifest** | `config-manifest.json` / `ConfigurationManifest` | The authoritative JSON registry that maps applications to configuration directories, declares shared root key vaults and shared namespaces, and sets global or per-application broker routing rules. |
| **Local Application Manifest** | `<runtimeRoot>/.nyssa-ai/config-manifest.json` | An optional owner-protected manifest placed beside an installed executable so a single application instance can isolate its settings or override broker routing without changing the user master manifest. |
| **User Master Manifest** | `~/.nyssa-ai/config-manifest.json` | The default OS-user-scoped manifest used when no explicit test path or **Local Application Manifest** is present. |
| **Broker Routing Policy** | `broker.isEnabled`, `broker.endpoint`, `applications.<app>.useBroker` | Manifest rules determining whether an application reads and writes configuration through the host's local configuration broker or directly on local disk. |
| **Broker Bypass Guard** | `BootstrapOptions.BypassBroker` | An internal programmatic flag used by the configuration broker daemon itself so opening its backing manifest never loops back into its own IPC endpoint. |
| **Broker IPC Session** | `mode: "config"` | A host-local Unix Domain Socket or Windows Named Pipe request/response session used by `NyssaAI.Configuration` clients to execute scoped configuration operations across OS user accounts. |
| **Configuration Namespace** | `<namespace>.json` | A named settings document grouping related configuration keys and provider envelopes (`plaintext`, `aesLocal`, `oauth`, or cloud vault pointers). |
| **Shared Namespace** | `namespaceRegistry` / `sharedNamespaces` | A manifest-registered namespace file shared across applications running under the same OS user account that opt into it. |
| **Scoped Keyring Slot** | `_manifest`, `_shared/<namespace>`, `<app>@local:<hash>` | An isolated OS credential-store entry preventing key collisions between the user master manifest, isolated local application manifests, and same-user shared namespaces. |
| **Recovery Handle** | `ConfigurationRecoveryHandle` | An HKDF-authenticated continuation token emitted when a multi-step namespace write or provider move is interrupted mid-flight. |

## Banned Synonyms & Drift

| Banned Term / Pattern | Canonical Replacement | Reason |
| :--- | :--- | :--- |
| `bootstrap.json` | **Local Application Manifest** (`config-manifest.json`) | Avoids inventing a second manifest file format; all source selection lives in `config-manifest.json`. |
| `Environment Variable Path Override` | **Configuration Manifest** or explicit `BootstrapOptions` | Process environment variables are never consulted for manifest discovery or provider selection. |
| `Direct Cross-Account File Sharing` | **Broker IPC Session** (`nyssa-config`) | OS file ACLs (`0600`/`0700`) and OS keyrings strictly isolate accounts; cross-user sharing must go through the broker. |
