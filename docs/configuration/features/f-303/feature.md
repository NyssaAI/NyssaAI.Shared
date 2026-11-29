---
id: F-303
phase: 3
status: complete
---

# F-303 Out-of-Band Secret Capture

## Summary

Implements `IConfigurationSecretWriter` (`CaptureSecretAsync` / `captureSecret` / `capture_secret`) so applications, CLIs, and AI agents can collect sensitive values directly from a human user out-of-band via `AdaptiveSecretInputProvider`, `LoopbackSecretInputProvider`, or `CliSecretInputProvider`, storing the secret under a non-plaintext provider and returning a metadata-only `SecretReceipt`.

## User Need

Interactive CLIs and AI-assisted workflows need to onboard API keys and passwords without the raw secret ever passing through shell history, LLM context windows, or application logs, while supporting both caller-forced storage providers and user-selectable provider choices with confirmation validation.

## Use Cases

- Dedicated `uc-*.md` specifications are pending. Implemented design and unit coverage lives in `SecretCaptureTests.cs` and `test_secret_capture.py`.

## Scope

- `IConfigurationSecretWriter` (`CaptureSecretAsync` / `captureSecret` / `capture_secret`) returning `Result<SecretReceipt>` containing storage metadata (`Namespace`, `Key`, `Provider`, etc.) and never returning the raw secret value.
- `CaptureSecretOptions` and `SecretCaptureMode` (`Adaptive`, `Browser`, `Cli`) controlling capture transport and provider selection.
- `ISecretInputProvider` implementations across `.NET`, `TypeScript/Node.js`, and `Python`:
  - `LoopbackSecretInputProvider`: ephemeral local HTTP loopback form on `127.0.0.1` with confirmation validation and provider selection UI when not forced by the caller.
  - `CliSecretInputProvider`: masked terminal prompt with confirmation validation and interactive provider selection when not forced by the caller.
  - `AdaptiveSecretInputProvider`: automatically selects browser loopback or CLI prompt based on environment availability and `SecretCaptureMode`.
- Caller-forced vs. user-selectable storage provider rules: rejects plaintext storage, enforces caller-forced provider when specified, and validates user-selected provider against registered non-plaintext providers (`"aesLocal"` and configured cloud vaults).

## Out of Scope

- Returning or echoing captured plaintext secrets to the calling process or logs.
- Interactive OAuth2 authorization code flows (owned by `F-202`).

## Inputs

- Target `(namespace, key)`, `CaptureSecretOptions` (optional forced `Provider`, `Mode`, prompt metadata), and injected or default `ISecretInputProvider`.

## Outputs

- Encrypted or cloud-vault-stored configuration entry in `<namespace>.json`.
- Metadata-only `SecretReceipt` returned to the caller.

## Acceptance

- Raw captured secret values are written directly to the selected non-plaintext provider (`"aesLocal"` or cloud vault) and are never returned in `SecretReceipt` or logged.
- Mismatched secret confirmation inputs are rejected by both loopback and CLI providers before storage.
- Caller-forced providers cannot be overridden by user input; when unforced, the user can select among registered non-plaintext providers.
- `.NET`, `TypeScript/Node.js`, and `Python` implementations pass all forced and unforced secret capture unit tests.

## Dependencies

- [F-003](../../features/f-003/feature.md)
- [F-101](../../features/f-101/feature.md)
- [F-103](../../features/f-103/feature.md)
- [F-203](../../features/f-203/feature.md)
