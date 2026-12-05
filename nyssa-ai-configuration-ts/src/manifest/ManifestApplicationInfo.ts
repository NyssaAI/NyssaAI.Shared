// Responsibility: Non-sensitive metadata describing one application entry in a configuration manifest.
// Public interface:
// `-- ManifestApplicationInfo
//     +-- configurationDirectory
//     +-- effectiveUseBroker
//     +-- lockTimeoutMs
//     +-- name
//     +-- sharedNamespaces
//     `-- useBroker

/**
 * ManifestApplicationInfo describes one application entry in a configuration manifest.
 */
export interface ManifestApplicationInfo {
  readonly name: string;
  readonly configurationDirectory: string;
  readonly lockTimeoutMs?: number | undefined;
  readonly sharedNamespaces: readonly string[];
  readonly useBroker?: boolean | undefined;
  readonly effectiveUseBroker: boolean;
}
