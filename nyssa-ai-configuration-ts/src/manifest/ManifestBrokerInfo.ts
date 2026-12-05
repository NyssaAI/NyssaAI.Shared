// Responsibility: Data contract describing broker enablement and endpoint configuration in the manifest.
// Public interface:
// `-- ManifestBrokerInfo
//     +-- endpoint
//     `-- isEnabled

/**
 * ManifestBrokerInfo describes broker policy configuration in the manifest.
 */
export interface ManifestBrokerInfo {
  readonly isEnabled: boolean;
  readonly endpoint?: string | null | undefined;
}
