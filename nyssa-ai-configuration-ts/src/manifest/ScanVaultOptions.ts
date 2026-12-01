// Responsibility: Options for unsealing and scanning non-sensitive secret metadata from a manifest-configured cloud vault.
// Public interface:
// `-- ScanVaultOptions
//     +-- commandRunner
//     +-- getCredential
//     +-- keyring
//     +-- manifestKeyring
//     +-- signal
//     `-- vaultFactories

import type { Result } from "@nyssa-ai/result";
import type { IKeyring } from "../keyring/IKeyring.js";
import type { IVaultProviderFactory } from "../vault/IVaultProviderFactory.js";
import type { BwsCommandRunner } from "../vault/bitwarden/BwsCommandRunner.js";

/**
 * Optional keyring, factory, credential, and cancellation overrides for `ConfigurationManifestAdmin.scanVault`.
 */
export interface ScanVaultOptions {
  /** Optional keyring used to unseal manifest bootstrap secrets (`_manifest`). */
  readonly keyring?: IKeyring | undefined;
  /** Optional alias for `keyring` matching `ConfigurationOptions.manifestKeyring`. */
  readonly manifestKeyring?: IKeyring | undefined;
  /** Optional custom `IVaultProviderFactory` registrations matched by `vault.kind`. */
  readonly vaultFactories?: readonly IVaultProviderFactory[] | undefined;
  /** Optional Bitwarden CLI command runner override when scanning `bitwarden-secrets` vaults. */
  readonly commandRunner?: BwsCommandRunner | undefined;
  /** Optional callback resolving dynamic OAuth or external vault credentials when `vault.credential` is configured. */
  readonly getCredential?: ((signal?: AbortSignal) => Promise<Result<string>>) | undefined;
  /** Optional cancellation signal forwarded to external vault commands. */
  readonly signal?: AbortSignal | undefined;
}
