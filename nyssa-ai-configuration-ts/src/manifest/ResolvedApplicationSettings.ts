// Responsibility: Data contract representing the settled configuration settings for one application.
// Public interface:
// `-- ResolvedApplicationSettings
//     +-- brokerEndpoint
//     +-- configurationDirectory
//     +-- effectiveUseBroker
//     +-- keyVaults
//     +-- lockTimeoutMs
//     `-- namespaceFiles

import type { VaultManifestEntry } from "./VaultManifestEntry.js";

/**
 * ResolvedApplicationSettings holds the normalized directory, timeout, and root keyVaults for an application.
 */
export interface ResolvedApplicationSettings {
  readonly configurationDirectory: string;
  readonly lockTimeoutMs: number;
  readonly keyVaults?: Readonly<Record<string, VaultManifestEntry>> | undefined;
  readonly namespaceFiles?: Readonly<Record<string, string>> | undefined;
  readonly effectiveUseBroker?: boolean | undefined;
  readonly brokerEndpoint?: string | undefined;
}
