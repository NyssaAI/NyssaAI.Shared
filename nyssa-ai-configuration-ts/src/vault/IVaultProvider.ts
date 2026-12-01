// Responsibility: Contract for external cloud key vault providers storing, deleting, listing, and renaming secrets.
// Public interface:
// `-- IVaultProvider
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
 * IVaultProvider adapts an external secret manager (such as Bitwarden Secrets Manager, Azure Key Vault, or HashiCorp Vault).
 */
export interface IVaultProvider {
  /** Unique provider name matching the manifest keyVault.name. */
  readonly name: string;

  /** Optional guarded two-phase recovery capability for F-204. */
  readonly recovery?: CloudKeyVaultRecovery | undefined;

  /** Retrieves a secret value by its versionless identifier ('namespace/key'). */
  getSecret(secretName: string, signal?: AbortSignal): Promise<Result<string>>;

  /** Stores a secret value under its versionless identifier ('namespace/key'). */
  setSecret(secretName: string, secretValue: string, signal?: AbortSignal): Promise<Result<void>>;

  /** Deletes a secret from the vault, reporting whether the secret was deleted or retained. */
  deleteSecret(
    secretName: string,
    signal?: AbortSignal
  ): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>>;

  /** Lists non-sensitive metadata for secrets stored in this vault in ordinal key order without exposing secret values. */
  listSecrets?(signal?: AbortSignal): Promise<Result<readonly VaultSecretMetadata[]>>;

  /** Renames a secret's key in place by its provider-native identifier without reading or altering its secret value. */
  renameSecret?(secretId: string, newKey: string, signal?: AbortSignal): Promise<Result<void>>;

  /** Deletes a secret directly by its provider-native identifier (including malformed names that cannot be parsed as pointers). */
  deleteSecretById?(secretId: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>>;
}
