// Responsibility: Non-sensitive metadata describing a shared root keyVaults entry in a configuration manifest.
// Public interface:
// `-- ManifestVaultInfo
//     +-- cacheTtlSeconds
//     +-- credential
//     +-- endpoint
//     +-- kind
//     +-- name
//     +-- secretKeyNames
//     `-- settings

/**
 * ManifestVaultInfo describes one root keyVaults entry without exposing or unsealing secret values.
 */
export interface ManifestVaultInfo {
  readonly name: string;
  readonly kind: string;
  readonly endpoint?: string | undefined;
  readonly credential?: string | undefined;
  readonly cacheTtlSeconds?: number | undefined;
  readonly settings: Readonly<Record<string, string>>;
  readonly secretKeyNames: readonly string[];
}
