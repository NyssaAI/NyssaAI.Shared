// Responsibility: Legacy I-prefixed compatibility alias for the ConfigurationMaintainer contract.
// Public interface:
// `-- IConfigurationMaintainer
//     +-- clearCache()
//     +-- move(namespace, key, destinationProvider, signal)
//     `-- recover(handle, signal)

import { type Result } from "@nyssa-ai/result";
import type { ConfigurationAttempt } from "./values/ConfigurationAttempt.js";
import type { ConfigurationMove } from "./values/ConfigurationMove.js";
import type { ConfigurationRecoveryHandle } from "./recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "./recovery/Types.js";

/**
 * Compatibility alias for `ConfigurationMaintainer`.
 */
export interface IConfigurationMaintainer {
  move(
    namespace: string,
    key: string,
    destinationProvider: string,
    signal?: AbortSignal
  ): Promise<ConfigurationAttempt<ConfigurationMove>>;

  recover(
    handle: ConfigurationRecoveryHandle,
    signal?: AbortSignal
  ): Promise<Result<ConfigurationRecoveryOutcome>>;

  clearCache(): void;
}
