// Responsibility: Internal backend contract unifying local encrypted ConfigurationStore and host-local Broker IPC routing.
// Public interface:
// `-- ConfigurationValuesStore
//     +-- authorize(namespace, key, options, signal)
//     +-- authorizeProvider(providerName, signal)
//     +-- clearCache()
//     +-- get(namespace, key, signal)
//     +-- getAs(namespace, key, signal)
//     +-- getAvailableSecretProviders()
//     +-- getNamespace(namespace, signal)
//     +-- list(namespace, signal)
//     +-- listEntryMetadata(namespace, signal)
//     +-- mergeSettings(namespace, value, signal)
//     +-- move(namespace, key, destinationProvider, signal)
//     +-- reauthorize(namespace, key, signal)
//     +-- recover(handle, signal)
//     +-- remove(namespace, key, signal)
//     +-- set(namespace, key, value, encrypted, provider, signal)
//     +-- setAs(namespace, key, value, encrypted, provider, signal)
//     +-- setDocumentWriteInterceptor(interceptor)
//     `-- setNamespace(namespace, value, signal)

import type { Result } from "@nyssa-ai/result";
import type { OAuthOptions } from "../oauth/OAuthOptions.js";
import type { ConfigurationRecoveryHandle } from "../recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "../recovery/Types.js";
import type { ConfigurationAttempt } from "./ConfigurationAttempt.js";
import type { ConfigurationEntryMetadata } from "./ConfigurationEntryMetadata.js";
import type { ConfigurationMove } from "./ConfigurationMove.js";
import type { ConfigurationRemoval } from "./ConfigurationRemoval.js";

/**
 * Backend contract shared by local file-backed ConfigurationStore and broker IPC ConfigurationStoreBrokerIpc.
 */
export interface ConfigurationValuesStore {
  setDocumentWriteInterceptor(interceptor?: (namespace: string) => Result<void>): void;
  clearCache(): void;
  getAvailableSecretProviders(): readonly string[];
  get(namespace: string, key: string, signal?: AbortSignal): Promise<Result<unknown>>;
  getAs<T>(namespace: string, key: string, signal?: AbortSignal): Promise<Result<T>>;
  getNamespace<T>(namespace: string, signal?: AbortSignal): Promise<Result<T>>;
  set(
    namespace: string,
    key: string,
    value: unknown,
    encrypted?: boolean,
    provider?: string,
    signal?: AbortSignal
  ): Promise<Result<void>>;
  setAs<T>(
    namespace: string,
    key: string,
    value: T,
    encrypted?: boolean,
    provider?: string,
    signal?: AbortSignal
  ): Promise<Result<void>>;
  setNamespace<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>>;
  mergeSettings<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>>;
  list(namespace: string, signal?: AbortSignal): Promise<Result<readonly string[]>>;
  listEntryMetadata(namespace: string, signal?: AbortSignal): Promise<Result<readonly ConfigurationEntryMetadata[]>>;
  remove(namespace: string, key: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>>;
  move(
    namespace: string,
    key: string,
    destinationProvider: string,
    signal?: AbortSignal
  ): Promise<ConfigurationAttempt<ConfigurationMove>>;
  authorize(namespace: string, key: string, options: OAuthOptions, signal?: AbortSignal): Promise<Result<void>>;
  authorizeProvider(providerName: string, signal?: AbortSignal): Promise<Result<void>>;
  reauthorize(namespace: string, key: string, signal?: AbortSignal): Promise<Result<void>>;
  recover(handle: ConfigurationRecoveryHandle, signal?: AbortSignal): Promise<Result<ConfigurationRecoveryOutcome>>;
}
