---
id: F-01.03
group: "01"
status: completed
---

# F-01.03 Application Registration, Startup Pipeline & Test Seams

## Summary

Registers and composes `IConfiguration` and `IConfigurationExtensions` (`AddNyssaConfiguration` in .NET; `ConfigurationClient.create` in TypeScript/Node.js and Python), resolves default application identity and paths, executes the ordered startup sequence, and provides dependency-injection seams for isolated testing.

## User Need

Developers need a one-line registration experience with sensible defaults for production and clean substitution seams (`IKeyring`, `IBrowserLauncher`, clock/time provider, HTTP client, and vault factories) so automated tests never touch the developer's real `~/.nyssa-ai/config-manifest.json` or OS credential store.

## Conceptual Context

- [C-01: Manifest Discovery & Broker Routing](../../concepts/c-01-manifest-discovery-and-broker-routing.md): governs how the startup pipeline selects between local files and the host configuration broker.

## Use Cases

- [UC-01.03.01: Register and Bootstrap Configuration with Zero Setup](uc-01.03.01-register-and-bootstrap-configuration-with-zero-setup.md)
- [UC-01.03.02: Customize Identity Paths and Lock Timeouts](uc-01.03.02-customize-identity-paths-and-lock-timeouts.md)
- [UC-01.03.03: Replace External Dependencies in Automated Tests](uc-01.03.03-replace-external-dependencies-in-automated-tests.md)

## Scope

- Registration entry points (`AddNyssaConfiguration()` with defaults, `NyssaConfigurationOptions` instance, or configuration callback; `ConfigurationClient.create(options)` in TypeScript/Node.js and Python).
- First-registration-wins semantics in dependency injection containers.
- Default option resolution:
  - `ApplicationName`: entry assembly `AssemblyTitle` / assembly name in .NET, or caller-supplied/package application name in Node.js and Python (failing startup if blank or missing).
  - `ConfigDirectory`: `<AppContext.BaseDirectory>/.nyssa-ai/config` (or `<cwd>/.nyssa-ai/config`).
  - `Bootstrap.ConfigManifest`: `~/.nyssa-ai/config-manifest.json`.
  - `Bootstrap.LockTimeout`: 10 seconds.
  - `Bootstrap.AutoProvisionApplication` (`autoProvisionApplication` / `auto_provision_application`): defaults to `true`; when set to `false`, startup fails closed with `NotFound` if the application section is absent from the manifest instead of creating it.
- Unified `Result` return contract across `NyssaAI.Result` (.NET), `@nyssa-ai/result` (TypeScript/Node.js), and `nyssa-ai-result` (Python).
- Ordered 6-step startup initialization pipeline upon first resolution:
  1. Validate options, application identity, and programmatic `BootstrapOptions` (`KeyVault` / `KeyVaults`).
  2. Read the manifest and read or provision the application's manifest section (`F-00.02`), unsealing any root `keyVaults.<name>.secrets` envelopes via `nyssa-ai-configuration/_manifest` (read-only) and applying manifest overrides (`configurationDirectory`, `lockTimeout`, and root `keyVaults` layered by vault name).
  3. Verify and prepare the canonical configuration directory (`F-00.01`).
  4. Retrieve or generate the 256-bit local protection key in `IKeyring` (`F-00.03`), even if the application initially writes only plaintext settings.
  5. Instantiate built-in providers (`"aesLocal"`, `"oauth"`) and optional cloud vault adapters for all configured vaults (`F-02.03`).
  6. Compose `ConfigurationStore` and `ConfigurationClient` for lazy per-namespace reads and writes.
- Test and host substitution seams for `IKeyring` (and optional `manifestKeyring`), `IBrowserLauncher`, `TimeProvider` / clock, `IHttpClientFactory` / `fetch`, and `ICloudKeyVaultFactory`.
- Operational logging uses each runtime's ambient facility: host logging in .NET, Python standard-library logging, and the process-wide `@nyssa-ai/logging` category logger in TypeScript. Python and TypeScript expose no logger injection seam.

## Out of Scope

- Eagerly loading all `<namespace>.json` files at startup (namespaces are loaded on demand when requested).
- Concrete third-party vault SDK implementations.

## Inputs

- `NyssaConfigurationOptions` / `ConfigurationOptions` (`ApplicationName`, `ConfigDirectory`, `BootstrapOptions`).
- Optional host/test-registered services (`IKeyring`, `IBrowserLauncher`, `TimeProvider`, `IHttpClientFactory`, `ICloudKeyVaultFactory[]`).

## Outputs

- Initialized `IConfiguration` and `IConfigurationExtensions` client instances.
- Startup exception (`InvalidOperationException` / failed initialization `Result`) if the manifest is unsafe/invalid, the configuration directory fails safety checks, the OS keyring is unavailable, or a configured vault factory is missing.

## Acceptance

- Resolving `IConfiguration` with default options provisions the manifest section, prepares the configuration folder, and ensures the encryption key exists in `IKeyring`.
- Startup fails immediately if `IKeyring` is unavailable, if a secret-bearing manifest is missing `nyssa-ai-configuration/_manifest`, or if the manifest/configuration directory fails `DirectorySafety` checks.
- Tests can substitute fakes for `IKeyring`, `IBrowserLauncher`, clock, HTTP transport, and vault factories without touching the host machine's real `~/.nyssa-ai/config-manifest.json` or OS credential store.
- `.NET`, `TypeScript/Node.js`, and `Python` implementations pass setup and isolation test suites.
- The path contract matches `.plan-product/config.json`.

## Dependencies

- [F-00.01](../f-00.01/feature.md)
- [F-00.02](../f-00.02/feature.md)
- [F-00.03](../f-00.03/feature.md)
- [F-01.01](../f-01.01/feature.md)
- [F-01.02](../f-01.02/feature.md)
