// Responsibility: Non-sensitive metadata describing a secret stored in an external cloud key vault without exposing secret values.
// Public interface:
// `-- VaultSecretMetadata
//     +-- id
//     +-- key
//     `-- projectId

/**
 * Non-sensitive metadata describing a secret stored in an external vault. Secret values are never included.
 */
export interface VaultSecretMetadata {
  /** Provider-specific unique identifier for the secret. */
  readonly id: string;
  /** Logical key or name of the secret in the vault. */
  readonly key: string;
  /** Optional project or scope identifier owning the secret. */
  readonly projectId?: string | undefined;
}
