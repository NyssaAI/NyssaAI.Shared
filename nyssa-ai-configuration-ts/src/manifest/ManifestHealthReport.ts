// Responsibility: Diagnostic health summary for a configuration manifest file without unsealing secret values.
// Public interface:
// `-- ManifestHealthReport
//     +-- applicationCount
//     +-- exists
//     +-- isPrivateFile
//     +-- issues
//     +-- manifestPath
//     +-- sharedNamespaceCount
//     `-- vaultCount

/**
 * Diagnostic health summary for a configuration manifest file without unsealing secret values.
 */
export interface ManifestHealthReport {
  /** Resolved full path to the configuration manifest file. */
  readonly manifestPath: string;
  /** Whether the manifest file exists on disk. */
  readonly exists: boolean;
  /** Whether the manifest file exists and passes private-file permission checks. */
  readonly isPrivateFile: boolean;
  /** Number of application sections declared in the manifest. */
  readonly applicationCount: number;
  /** Number of root key vaults declared in the manifest. */
  readonly vaultCount: number;
  /** Number of shared namespaces registered in `namespaceRegistry`. */
  readonly sharedNamespaceCount: number;
  /** Permission, schema, or structural diagnostic issues detected during inspection. */
  readonly issues: readonly string[];
}
