// Responsibility: Legacy I-prefixed compatibility alias for the Configuration contract.
// Public interface:
// `-- IConfiguration
//     +-- authorize(namespace, key, options, signal)
//     +-- authorizeProvider(providerName, signal)
//     +-- captureSecret(namespace, key, options, signal)
//     +-- clearCache()
//     +-- get(namespace, key, signal)
//     +-- getAs(namespace, key, signal)
//     +-- getNamespace(namespace, signal)
//     +-- list(namespace, signal)
//     +-- listEntryMetadata(namespace, signal)
//     +-- mergeSettings(namespace, value, signal)
//     +-- move(namespace, key, destinationProvider, signal)
//     +-- reauthorize(namespace, key, signal)
//     +-- recover(handle, signal)
//     +-- remove(namespace, key, signal)
//     +-- set(namespace, key, value, options, signal)
//     +-- setAs(namespace, key, value, options, signal)
//     `-- setNamespace(namespace, value, signal)

import { type Result } from "@nyssa-ai/result";
import type { ConfigurationAttempt } from "./values/ConfigurationAttempt.js";
import type { SetOptions } from "./SetOptions.js";
import type { ConfigurationRemoval } from "./values/ConfigurationRemoval.js";
import type { ConfigurationMove } from "./values/ConfigurationMove.js";
import type { OAuthOptions } from "./oauth/OAuthOptions.js";
import type { ConfigurationRecoveryHandle } from "./recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "./recovery/Types.js";
import type { CaptureSecretOptions } from "./CaptureSecretOptions.js";
import type { SecretReceipt } from "./SecretReceipt.js";
import type { ConfigurationEntryMetadata } from "./values/ConfigurationEntryMetadata.js";

/**
 * @deprecated Prefer `Configuration` (or narrower `ConfigurationReader`, `ConfigurationWriter`, `ConfigurationOAuthWriter`, `ConfigurationMaintainer`).
 */
export interface IConfiguration {
  captureSecret(
    namespace: string,
    key: string,
    options?: CaptureSecretOptions,
    signal?: AbortSignal
  ): Promise<Result<SecretReceipt>>;

  get(namespace: string, key: string, signal?: AbortSignal): Promise<Result<string>>;
  getAs<T>(namespace: string, key: string, signal?: AbortSignal): Promise<Result<T>>;
  getNamespace<T>(namespace: string, signal?: AbortSignal): Promise<Result<T>>;
  set(
    namespace: string,
    key: string,
    value: string,
    options?: SetOptions,
    signal?: AbortSignal
  ): Promise<Result<void>>;
  setAs<T>(
    namespace: string,
    key: string,
    value: T,
    options?: SetOptions,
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
  authorize(
    namespace: string,
    key: string,
    options: OAuthOptions,
    signal?: AbortSignal
  ): Promise<Result<void>>;
  authorizeProvider(providerName: string, signal?: AbortSignal): Promise<Result<void>>;
  reauthorize(namespace: string, key: string, signal?: AbortSignal): Promise<Result<void>>;
  recover(
    handle: ConfigurationRecoveryHandle,
    signal?: AbortSignal
  ): Promise<Result<ConfigurationRecoveryOutcome>>;
  clearCache(): void;
}
