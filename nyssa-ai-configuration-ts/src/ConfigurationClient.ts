// Responsibility: Primary entrypoint orchestrating manifest resolution, keyring custody, vault factories, cache eviction, and configuration store operations.
// Public interface:
// `-- ConfigurationClient
//     +-- applicationName
//     +-- authorize(namespace, key, options, signal)
//     +-- authorizeProvider(providerName, signal)
//     +-- captureSecret(namespace, key, options, signal)
//     +-- clearCache()
//     +-- configurationDirectory
//     +-- get(namespace, key, signal)
//     +-- getAs(namespace, key, signal)
//     +-- getNamespace(namespace, signal)
//     +-- initialize(options)
//     +-- list(namespace, signal)
//     +-- listEntryMetadata(namespace, signal)
//     +-- mergeSettings(namespace, value, signal)
//     +-- move(namespace, key, destinationProvider, signal)
//     +-- reauthorize(namespace, key, signal)
//     +-- recover(handle, signal)
//     +-- remove(namespace, key, signal)
//     +-- set(namespace, key, value, options, signal)
//     +-- setAs(namespace, key, value, options, signal)
//     +-- setDocumentWriteInterceptor(interceptor)
//     `-- setNamespace(namespace, value, signal)

import * as crypto from "node:crypto";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationAttempt } from "./values/ConfigurationAttempt.js";
import { ConfigurationBootstrap } from "./ConfigurationBootstrap.js";
import type { ConfigurationStore } from "./values/ConfigurationStore.js";
import type { Configuration } from "./Configuration.js";
import type { ConfigurationMaintainer } from "./ConfigurationMaintainer.js";
import type { IConfiguration } from "./IConfiguration.js";
import type { IConfigurationMaintainer } from "./IConfigurationMaintainer.js";
import type { SetOptions } from "./SetOptions.js";
import type { ConfigurationOptions } from "./ConfigurationOptions.js";
import type { ConfigurationRemoval } from "./values/ConfigurationRemoval.js";
import type { ConfigurationEntryMetadata } from "./values/ConfigurationEntryMetadata.js";
import type { ConfigurationMove } from "./values/ConfigurationMove.js";
import type { OAuthOptions } from "./oauth/OAuthOptions.js";
import type { ConfigurationRecoveryHandle } from "./recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "./recovery/Types.js";
import type { LogRecord } from "./logging/LogRecord.js";
import { emitConfigurationLog } from "./logging/emitConfigurationLog.js";
import type { CaptureSecretOptions } from "./CaptureSecretOptions.js";
import type { SecretReceipt } from "./SecretReceipt.js";
import type { SecretPromptRequest } from "./secretInput/SecretPromptRequest.js";
import { AdaptiveSecretInputProvider } from "./secretInput/AdaptiveSecretInputProvider.js";

/**
 * ConfigurationClient orchestrates manifest resolution, master key custody, external vaults,
 * OAuth 2.0 PKCE credentials, secret cache eviction, and cross-process namespace documents.
 */
export class ConfigurationClient {
  private static readonly CLIENT_VERSION = "0.11.0";

  public readonly applicationName: string;
  public readonly configurationDirectory: string;
  private readonly _store: ConfigurationStore;

  private constructor(
    applicationName: string,
    configurationDirectory: string,
    store: ConfigurationStore
  ) {
    this.applicationName = applicationName;
    this.configurationDirectory = configurationDirectory;
    this._store = store;
  }

  /** Initializes a ConfigurationClient according to the supplied or default options. */
  public static async initialize(options?: ConfigurationOptions): Promise<Result<ConfigurationClient>> {
    const bootRes = await ConfigurationBootstrap.createStore(options);
    if (!bootRes.ok) {
      return bootRes;
    }

    const { applicationName, configurationDirectory, store } = bootRes.value;
    return ok(new ConfigurationClient(applicationName, configurationDirectory, store));
  }

  /** Registers an optional write interceptor for simulating disk write failures in tests. */
  public setDocumentWriteInterceptor(interceptor?: (namespace: string) => Result<void>): void {
    this._store.setDocumentWriteInterceptor(interceptor);
  }

  /** Evicts all cached cloud vault secrets held by this client instance. */
  public clearCache(): void {
    const start = performance.now();
    this._store.clearCache();
    this.safeLog({
      timestamp: new Date().toISOString(),
      level: "info",
      event: "configuration.clearCache.completed",
      service: this.applicationName,
      version: ConfigurationClient.CLIENT_VERSION,
      operation: "clearCache",
      correlationId: crypto.randomUUID(),
      durationMs: Math.round(performance.now() - start)
    });
  }

  public async captureSecret(
    namespace: string,
    key: string,
    options?: CaptureSecretOptions,
    signal?: AbortSignal
  ): Promise<Result<SecretReceipt>> {
    return this.executeLogged("captureSecret", async () => {
      const opts = options ?? {};
      let available = this._store.getAvailableSecretProviders();
      if (opts.forcedProvider !== undefined) {
        if (!available.includes(opts.forcedProvider)) {
          return fail(`Forced secret storage provider '${opts.forcedProvider}' is not available.`, "Validation");
        }
        available = [opts.forcedProvider];
      } else if (opts.allowedProviders && opts.allowedProviders.length > 0) {
        available = available.filter((p) => opts.allowedProviders!.includes(p));
        if (available.length === 0) return fail("No allowed secret storage providers are available.", "Validation");
      }
      const preferred = opts.forcedProvider ?? opts.preferredProvider ?? opts.targetProvider;
      const defaultProvider = preferred && available.includes(preferred) ? preferred : available.includes("aesLocal") ? "aesLocal" : available[0] ?? "aesLocal";
      const promptRequest: SecretPromptRequest = {
        namespace,
        key,
        promptMessage: opts.promptMessage ?? `Enter secret for '${namespace}/${key}'`,
        availableProviders: available,
        defaultProvider,
        confirm: opts.confirm ?? true,
        timeoutMs: opts.timeoutMs
      };
      const provider = opts.inputProvider ?? new AdaptiveSecretInputProvider(opts.mode);
      const captureRes = await provider.captureSecret(promptRequest, signal);
      if (!captureRes.ok) return captureRes;

      const captured = captureRes.value;
      try {
        const targetProvider = captured.selectedProvider;
        const setRes = await this._store.set(
          namespace,
          key,
          captured.secret,
          targetProvider === "aesLocal",
          targetProvider,
          signal
        );
        if (!setRes.ok) return setRes;

        const receipt: SecretReceipt = { namespace, key, provider: targetProvider, storedAtUtc: new Date() };
        return ok(receipt);
      } finally {
        captured.dispose();
      }
    });
  }

  public async get(namespace: string, key: string, signal?: AbortSignal): Promise<Result<string>> {
    return this.executeLogged("get", async () => {
      const res = await this._store.get(namespace, key, signal);
      if (!res.ok) return res;
      return ok(typeof res.value !== "string" ? JSON.stringify(res.value) : res.value);
    });
  }

  public async getAs<T>(namespace: string, key: string, signal?: AbortSignal): Promise<Result<T>> {
    return this.executeLogged("getAs", async () => {
      const res = await this._store.get(namespace, key, signal);
      if (!res.ok) return res;
      if (res.value === null) {
        return fail(`The configuration value at '${namespace}/${key}' deserialized to null.`, "Validation");
      }
      return ok(res.value as T);
    });
  }

  public async getNamespace<T>(namespace: string, signal?: AbortSignal): Promise<Result<T>> {
    return this.executeLogged("getNamespace", async () => this._store.getNamespace<T>(namespace, signal));
  }

  public async set(namespace: string, key: string, value: string, options?: SetOptions, signal?: AbortSignal): Promise<Result<void>> {
    return this.executeLogged("set", async () => this._store.set(namespace, key, value, options?.encrypted, options?.provider, signal));
  }

  public async setAs<T>(namespace: string, key: string, value: T, options?: SetOptions, signal?: AbortSignal): Promise<Result<void>> {
    return this.executeLogged("setAs", async () => this._store.set(namespace, key, value, options?.encrypted, options?.provider, signal));
  }

  public async setNamespace<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>> {
    return this.executeLogged("setNamespace", async () => this._store.setNamespace<T>(namespace, value, signal));
  }

  public async mergeSettings<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>> {
    return this.executeLogged("mergeSettings", async () => this._store.mergeSettings<T>(namespace, value, signal));
  }

  public async list(namespace: string, signal?: AbortSignal): Promise<Result<readonly string[]>> {
    return this.executeLogged("list", async () => this._store.list(namespace, signal));
  }

  public async listEntryMetadata(namespace: string, signal?: AbortSignal): Promise<Result<readonly ConfigurationEntryMetadata[]>> {
    return this.executeLogged("listEntryMetadata", async () => this._store.listEntryMetadata(namespace, signal));
  }

  public async remove(namespace: string, key: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>> {
    return this.executeLogged("remove", async () => this._store.remove(namespace, key, signal));
  }

  public async move(namespace: string, key: string, destinationProvider: string, signal?: AbortSignal): Promise<ConfigurationAttempt<ConfigurationMove>> {
    return this.executeLogged("move", async () => this._store.move(namespace, key, destinationProvider, signal));
  }

  public async authorize(namespace: string, key: string, options: OAuthOptions, signal?: AbortSignal): Promise<Result<void>> {
    return this.executeLogged("authorize", async () => this._store.authorize(namespace, key, options, signal));
  }

  public async authorizeProvider(providerName: string, signal?: AbortSignal): Promise<Result<void>> {
    return this.executeLogged("authorizeProvider", async () => this._store.authorizeProvider(providerName, signal));
  }

  public async reauthorize(namespace: string, key: string, signal?: AbortSignal): Promise<Result<void>> {
    return this.executeLogged("reauthorize", async () => this._store.reauthorize(namespace, key, signal));
  }

  public async recover(handle: ConfigurationRecoveryHandle, signal?: AbortSignal): Promise<Result<ConfigurationRecoveryOutcome>> {
    return this.executeLogged("recover", async () => this._store.recover(handle, signal));
  }

  private async executeLogged<T extends { readonly ok: boolean; readonly error?: unknown }>(
    operation: string,
    action: () => Promise<T>
  ): Promise<T> {
    const start = performance.now();
    const correlationId = crypto.randomUUID();

    try {
      const result = await action();
      const durationMs = Math.round(performance.now() - start);
      const level: LogRecord["level"] = result.ok ? "info" : "warn";
      const errStr = typeof result.error === "string" ? result.error : String(result.error ?? "");
      this.safeLog({
        timestamp: new Date().toISOString(),
        level,
        event: `configuration.${operation}.${result.ok ? "completed" : "failed"}`,
        service: this.applicationName,
        version: ConfigurationClient.CLIENT_VERSION,
        operation,
        correlationId,
        durationMs,
        ...(result.ok ? {} : { error: errStr })
      });
      return result;
    } catch (err) {
      const durationMs = Math.round(performance.now() - start);
      const message = err instanceof Error ? err.message : String(err);
      this.safeLog({
        timestamp: new Date().toISOString(),
        level: "error",
        event: `configuration.${operation}.unexpected_failure`,
        service: this.applicationName,
        version: ConfigurationClient.CLIENT_VERSION,
        operation,
        correlationId,
        durationMs,
        error: message
      });
      throw err;
    }
  }

  private safeLog(record: LogRecord): void {
    emitConfigurationLog(record);
  }
}

const _typeCheck: Configuration = null as unknown as ConfigurationClient;
const _typeCheckLegacy: IConfiguration = _typeCheck;
const _typeCheckMaintainer: ConfigurationMaintainer = _typeCheck;
const _typeCheckLegacyMaintainer: IConfigurationMaintainer = _typeCheck;
void _typeCheck;
void _typeCheckLegacy;
void _typeCheckMaintainer;
void _typeCheckLegacyMaintainer;
