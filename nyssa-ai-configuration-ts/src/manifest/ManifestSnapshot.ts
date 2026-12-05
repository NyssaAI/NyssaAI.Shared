// Responsibility: Read-only snapshot of a configuration manifest's non-sensitive metadata.
// Public interface:
// `-- ManifestSnapshot
//     +-- applications
//     +-- broker
//     +-- keyVaults
//     `-- namespaceRegistry

import type { ManifestApplicationInfo } from "./ManifestApplicationInfo.js";
import type { ManifestVaultInfo } from "./ManifestVaultInfo.js";
import type { ManifestBrokerInfo } from "./ManifestBrokerInfo.js";

/**
 * ManifestSnapshot contains registered applications, root key vaults (secret key names only),
 * and shared namespace mappings.
 */
export interface ManifestSnapshot {
  readonly applications: readonly ManifestApplicationInfo[];
  readonly keyVaults: readonly ManifestVaultInfo[];
  readonly namespaceRegistry: Readonly<Record<string, string>>;
  readonly broker: ManifestBrokerInfo;
}
