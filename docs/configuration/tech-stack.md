# Tech Stack

Record high-level technology context for planning. Keep this file descriptive.

## Stack Summary

NyssaAI Configuration is a multi-language infrastructure component in the `NyssaAI.Shared` monorepo, shipping as a Native AOT .NET 10 library (`NyssaAI.Configuration`), an ESM TypeScript/Node.js package (`@nyssa-ai/configuration`), and a Python 3.12+ package (`nyssa-ai-configuration`). All three implementations share identical on-disk JSON schemas, cross-process locking, OS permission rules, binary cryptographic wire formats, and the host-local Broker IPC wire protocol (`mode: "config"`).

## Languages and Runtimes

- **C# / .NET 10.0 (`nyssa-ai-configuration-cs/`):**
  - Target framework `net10.0` with `<Nullable>enable</Nullable>`, `<ImplicitUsings>enable</ImplicitUsings>`, `<AllowUnsafeBlocks>true</AllowUnsafeBlocks>`, and `<IsAotCompatible>true</IsAotCompatible>`.
  - Runs on Windows, Linux, and macOS, including Native AOT and trimmed deployments.
- **TypeScript / Node.js >= 24 (`nyssa-ai-configuration-ts/`):**
  - Package `@nyssa-ai/configuration`, ESM (`"type": "module"`), strict TypeScript compiler checks (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- **Python >= 3.12 (`nyssa-ai-configuration-py/`):**
  - Package `nyssa-ai-configuration`, strict `mypy --strict` typing and `pytest` suites.

## Frameworks and Services

- **.NET Dependencies & Abstractions:**
  - `Microsoft.Extensions.DependencyInjection.Abstractions`, `Microsoft.Extensions.Http`, `Microsoft.Extensions.Logging.Abstractions`, `NyssaAI.Result`.
  - `System.Security.Cryptography` (`AesGcm`, `HKDF`, `RandomNumberGenerator`, `CryptographicOperations`), `System.Net.Sockets` (Unix Domain Sockets), and `System.IO.Pipes` (`NamedPipeClientStream`).
  - Platform bindings for OS credential stores: Windows `Advapi32`, macOS `Security.framework`, and Linux `systemd-creds`.
- **Node.js / TypeScript & Python Dependencies:**
  - Built-in `node:crypto`, `node:fs/promises`, `node:http`, `node:net` (Unix socket / Named Pipe IPC) in TypeScript; `cryptography`, `socket` / `pywin32` or ctypes Named Pipe IPC in Python.
- **Host Configuration Broker (`NyssaAI.Configuration.Broker`):**
  - Connects over `/run/nyssa-config/nyssa-config.sock` (Linux), `/var/run/nyssa-config/nyssa-config.sock` (macOS), or Named Pipe `nyssa-config` (Windows) using UTF-8 newline-delimited JSON (`mode: "config"`).

## Storage and Artifacts

- **Manifest Discovery (`config-manifest.json`, schema `version: 1`):**
  - Checked in order: explicit code pin -> `<runtimeRoot>/.nyssa-ai/config-manifest.json` (Local Application Manifest) -> `~/.nyssa-ai/config-manifest.json` (User Master Manifest).
  - Supports root `keyVaults`, root `namespaceRegistry`, optional root `broker` (`isEnabled`, `endpoint`), and per-application `applications.<app>` (`configurationDirectory`, `lockTimeoutMs`, `sharedNamespaces`, optional `useBroker`).
- **Namespace Documents (`<configurationDirectory>/<namespace>.json`):**
  - Compact `ConfigurationValue` envelopes protected by sidecar `.lock` files and atomic temp-file swaps.
- **Scoped Local Encryption (`aesLocal`, FormatVersion 2 AES-256-GCM):**
  - User Master Manifest app key: `(service = <ApplicationName>, account = "configuration-key")`.
  - Local Application Manifest app key: `(service = <ApplicationName>, account = "configuration-key@local:<16-hex-sha256-of-canonical-manifest-dir>")`.
  - Same-user `sharedNamespaces` key: `(service = "nyssa-ai-configuration", account = "_shared/<namespace>")` with AAD `("shared/<namespace>", "<key>")`.
  - Manifest vault bootstrap key: `(service = "nyssa-ai-configuration", account = "_manifest")`.

## Tooling

- **.NET:** `dotnet build NyssaAI.Shared.slnx`, `./scripts/run-tests.ps1`, `./scripts/verify-packages.ps1`, `bash scripts/verify-native.sh`.
- **TypeScript:** `npm --prefix nyssa-ai-configuration-ts run build && npm --prefix nyssa-ai-configuration-ts test`.
- **Python:** `python -m mypy nyssa-ai-configuration-py/src --strict` and `python -m pytest nyssa-ai-configuration-py/test`.

## Constraints and Unknowns

- **Zero Environment-Variable Injection:** Manifest discovery and broker routing never read process environment variables or untrusted working directories.
- **Native AOT & Strict Typing:** All new manifest broker fields and Broker IPC JSON envelopes in `.NET` must use source-generated `JsonSerializerContext` with zero trim/AOT warnings.
