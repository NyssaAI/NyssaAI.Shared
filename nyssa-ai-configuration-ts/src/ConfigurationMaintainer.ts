// Responsibility: Public maintenance contract for migrating configuration providers, recovering interrupted writes, and evicting cached secrets.
// Public interface:
// `-- ConfigurationMaintainer
//     +-- clearCache()
//     +-- move(namespace, key, destinationProvider, signal)
//     `-- recover(handle, signal)

import { type Result } from "@nyssa-ai/result";
import type { ConfigurationAttempt } from "./values/ConfigurationAttempt.js";
import type { ConfigurationMove } from "./values/ConfigurationMove.js";
import type { ConfigurationRecoveryHandle } from "./recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "./recovery/Types.js";

/**
 * ConfigurationMaintainer migrates configuration keys across providers, recovers interrupted multi-step writes,
 * and evicts cached cloud vault secrets.
 */
export interface ConfigurationMaintainer {
  /**
   * Migrates an existing configuration key to a new provider, writing to the destination first and withdrawing the source copy.
   */
  move(
    namespace: string,
    key: string,
    destinationProvider: string,
    signal?: AbortSignal
  ): Promise<ConfigurationAttempt<ConfigurationMove>>;

  /**
   * Replays an interrupted multi-step write using its portable recovery handle.
   */
  recover(
    handle: ConfigurationRecoveryHandle,
    signal?: AbortSignal
  ): Promise<Result<ConfigurationRecoveryOutcome>>;

  /**
   * Evicts all cached cloud vault secrets held by this configuration instance.
   */
  clearCache(): void;
}
