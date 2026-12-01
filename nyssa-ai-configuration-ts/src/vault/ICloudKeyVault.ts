// Responsibility: Compatibility alias contract for external cloud key vault providers matching ICloudKeyVault.
// Public interface:
// `-- ICloudKeyVault
//     +-- deleteSecret(secretName, signal)
//     +-- deleteSecretById(secretId, signal)
//     +-- getSecret(secretName, signal)
//     +-- listSecrets(signal)
//     +-- name
//     +-- recovery
//     +-- renameSecret(secretId, newKey, signal)
//     `-- setSecret(secretName, secretValue, signal)

import { type Result } from "@nyssa-ai/result";
import type { ConfigurationRemoval } from "../values/ConfigurationRemoval.js";
import type { CloudKeyVaultRecovery } from "./CloudKeyVaultRecovery.js";
import type { VaultSecretMetadata } from "./VaultSecretMetadata.js";

/**
 * Cross-language parity alias for `IVaultProvider`.
 */
export interface ICloudKeyVault {
  readonly name: string;
  readonly recovery?: CloudKeyVaultRecovery | undefined;
  getSecret(secretName: string, signal?: AbortSignal): Promise<Result<string>>;
  setSecret(secretName: string, secretValue: string, signal?: AbortSignal): Promise<Result<void>>;
  deleteSecret(
    secretName: string,
    signal?: AbortSignal
  ): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>>;
  listSecrets?(signal?: AbortSignal): Promise<Result<readonly VaultSecretMetadata[]>>;
  renameSecret?(secretId: string, newKey: string, signal?: AbortSignal): Promise<Result<void>>;
  deleteSecretById?(secretId: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>>;
}
