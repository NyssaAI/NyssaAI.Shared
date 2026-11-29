// Responsibility: Non-sensitive metadata describing one application entry in a configuration manifest.
// Public interface:
// `-- ManifestApplicationInfo
//     +-- configurationDirectory
//     +-- lockTimeoutMs
//     +-- name
//     `-- sharedNamespaces

/**
 * ManifestApplicationInfo describes one application entry in a configuration manifest.
 */
export interface ManifestApplicationInfo {
  readonly name: string;
  readonly configurationDirectory: string;
  readonly lockTimeoutMs?: number | undefined;
  readonly sharedNamespaces: readonly string[];
}
