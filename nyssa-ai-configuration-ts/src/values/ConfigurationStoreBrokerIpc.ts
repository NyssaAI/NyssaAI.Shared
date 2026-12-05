// Responsibility: Route all Configuration operations to the host-local configuration broker over IPC without creating local directories or touching the keyring.
// Public interface:
// `-- ConfigurationStoreBrokerIpc
//     +-- authorize(_namespace, _key, _options, signal)
//     +-- authorizeProvider(_providerName, signal)
//     +-- clearCache()
//     +-- get(namespace, key, signal)
//     +-- getAs(namespace, key, signal)
//     +-- getAvailableSecretProviders()
//     +-- getNamespace(namespace, signal)
//     +-- list(namespace, signal)
//     +-- listEntryMetadata(namespace, signal)
//     +-- mergeSettings(namespace, value, signal)
//     +-- move(namespace, key, destinationProvider, signal)
//     +-- new(applicationName, endpoint, timeoutMs)
//     +-- reauthorize(_namespace, _key, signal)
//     +-- recover(handle, signal)
//     +-- remove(namespace, key, signal)
//     +-- set(namespace, key, value, encrypted, provider, signal)
//     +-- setAs(namespace, key, value, encrypted, provider, signal)
//     +-- setDocumentWriteInterceptor(_interceptor)
//     `-- setNamespace(namespace, value, signal)

import { Error as ResultError, ok, fail, type Result } from "@nyssa-ai/result";
import type { OAuthOptions } from "../oauth/OAuthOptions.js";
import type { ConfigurationRecoveryHandle } from "../recovery/ConfigurationRecoveryHandle.js";
import type { ConfigurationRecoveryOutcome } from "../recovery/Types.js";
import { BrokerIpcTransport } from "./BrokerIpcTransport.js";
import { BrokerIpcPayloadMapper } from "./BrokerIpcPayloadMapper.js";
import { ConfigurationAttempt } from "./ConfigurationAttempt.js";
import type { ConfigurationEntryMetadata } from "./ConfigurationEntryMetadata.js";
import type { ConfigurationMove } from "./ConfigurationMove.js";
import type { ConfigurationRemoval } from "./ConfigurationRemoval.js";
import type { ConfigurationValuesStore } from "./ConfigurationValuesStore.js";

const INTERACTIVE_OAUTH_ERROR = ResultError.fromMessages(
  "Interactive sign-in is not supported in broker mode.",
  "configuration: interactive OAuth authorization is not available when routing through the configuration broker",
  "Validation"
);

/**
 * Broker-backed ConfigurationValuesStore forwarding operations over NDJSON IPC.
 */
export class ConfigurationStoreBrokerIpc {
  private readonly _applicationName: string;
  private readonly _transport: BrokerIpcTransport;

  public constructor(applicationName: string, endpoint?: string | null, timeoutMs?: number) {
    this._applicationName = applicationName;
    this._transport = new BrokerIpcTransport(endpoint, timeoutMs);
  }

  public setDocumentWriteInterceptor(_interceptor?: (namespace: string) => Result<void>): void {
    // No local namespace documents exist in broker mode.
  }

  public clearCache(): void {
    // Cache eviction is owned by the broker process in broker mode.
  }

  public getAvailableSecretProviders(): readonly string[] {
    return ["aesLocal", "literal"];
  }

  public async get(namespace: string, key: string, signal?: AbortSignal): Promise<Result<unknown>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "get", application: this._applicationName, namespace, key },
      signal
    );
    return result.ok ? BrokerIpcPayloadMapper.extractValueString(result.value.value, namespace, key) : result;
  }

  public async getAs<T>(namespace: string, key: string, signal?: AbortSignal): Promise<Result<T>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "get", application: this._applicationName, namespace, key },
      signal
    );
    return result.ok
      ? BrokerIpcPayloadMapper.deserializeKeyedValue<T>(result.value.value, result.value.json, namespace, key)
      : result;
  }

  public async getNamespace<T>(namespace: string, signal?: AbortSignal): Promise<Result<T>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "getNamespace", application: this._applicationName, namespace },
      signal
    );
    return result.ok ? BrokerIpcPayloadMapper.deserializeNamespaceValue<T>(result.value.value, namespace) : result;
  }

  public async set(
    namespace: string,
    key: string,
    value: unknown,
    encrypted?: boolean,
    provider?: string,
    signal?: AbortSignal
  ): Promise<Result<void>> {
    if (value === undefined) return fail("Configuration value cannot be undefined.", "Validation");
    const isJson = typeof value !== "string";
    let serialized: string;
    if (isJson) {
      const serRes = BrokerIpcPayloadMapper.serializePayload(value, "Configuration value cannot be undefined.");
      if (!serRes.ok) return serRes;
      serialized = serRes.value;
    } else {
      serialized = value;
    }
    const effectiveProvider = this.resolveWriteProvider(encrypted, provider);
    const { result } = await this._transport.send(
      {
        mode: "config",
        operation: "set",
        application: this._applicationName,
        namespace,
        key,
        value: serialized,
        ...(effectiveProvider !== undefined ? { provider: effectiveProvider } : {}),
        ...(isJson ? { json: true } : {})
      },
      signal
    );
    return result.ok ? ok(undefined) : result;
  }

  public async setAs<T>(
    namespace: string,
    key: string,
    value: T,
    encrypted?: boolean,
    provider?: string,
    signal?: AbortSignal
  ): Promise<Result<void>> {
    const serRes = BrokerIpcPayloadMapper.serializePayload(value, "Configuration value cannot be undefined.");
    if (!serRes.ok) return serRes;
    const effectiveProvider = this.resolveWriteProvider(encrypted, provider);
    const { result } = await this._transport.send(
      {
        mode: "config",
        operation: "set",
        application: this._applicationName,
        namespace,
        key,
        value: serRes.value,
        ...(effectiveProvider !== undefined ? { provider: effectiveProvider } : {}),
        json: true
      },
      signal
    );
    return result.ok ? ok(undefined) : result;
  }

  public async setNamespace<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>> {
    return this.writeNamespace(namespace, value, true, signal);
  }

  public async mergeSettings<T>(namespace: string, value: T, signal?: AbortSignal): Promise<ConfigurationAttempt<void>> {
    return this.writeNamespace(namespace, value, false, signal);
  }

  public async list(namespace: string, signal?: AbortSignal): Promise<Result<readonly string[]>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "list", application: this._applicationName, namespace },
      signal
    );
    return result.ok ? ok(result.value.keys ?? []) : result;
  }

  public async listEntryMetadata(
    namespace: string,
    signal?: AbortSignal
  ): Promise<Result<readonly ConfigurationEntryMetadata[]>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "listMetadata", application: this._applicationName, namespace },
      signal
    );
    return result.ok ? ok(BrokerIpcPayloadMapper.mapMetadata(result.value.metadata)) : result;
  }

  public async remove(namespace: string, key: string, signal?: AbortSignal): Promise<Result<ConfigurationRemoval>> {
    const { result } = await this._transport.send(
      { mode: "config", operation: "remove", application: this._applicationName, namespace, key },
      signal
    );
    return result.ok ? ok({ remoteValueRemains: Boolean(result.value.removal?.remoteValueRemains) }) : result;
  }

  public async move(
    namespace: string,
    key: string,
    destinationProvider: string,
    signal?: AbortSignal
  ): Promise<ConfigurationAttempt<ConfigurationMove>> {
    const trimmed = (destinationProvider ?? "").trim();
    const lower = trimmed.toLowerCase();
    const normalized =
      trimmed.length === 0 || lower === "default" || lower === "literal"
        ? null
        : trimmed;

    const { result, recoveryHandle } = await this._transport.send(
      { mode: "config", operation: "move", application: this._applicationName, namespace, key, provider: normalized },
      signal
    );
    const handle = BrokerIpcPayloadMapper.importOptionalHandle(recoveryHandle);
    if (!result.ok) {
      return new ConfigurationAttempt<ConfigurationMove>(
        result as unknown as Result<ConfigurationMove>,
        handle ? BrokerIpcPayloadMapper.createProgress(namespace, "Move", "Unfinished") : undefined,
        handle
      );
    }

    const sourceValueRemains = !(result.value.move?.sourceWithdrawn ?? true);
    const progress = sourceValueRemains
      ? BrokerIpcPayloadMapper.createProgress(namespace, "Move", "Unfinished")
      : undefined;
    return new ConfigurationAttempt(
      ok({
        sourceValueRemains,
        ...(progress !== undefined ? { progress } : {}),
        ...(handle !== undefined ? { recoveryHandle: handle } : {})
      }),
      progress,
      handle
    );
  }

  public async authorize(_namespace: string, _key: string, _options: OAuthOptions, signal?: AbortSignal): Promise<Result<void>> {
    signal?.throwIfAborted();
    return fail(INTERACTIVE_OAUTH_ERROR);
  }

  public async authorizeProvider(_providerName: string, signal?: AbortSignal): Promise<Result<void>> {
    signal?.throwIfAborted();
    return fail(INTERACTIVE_OAUTH_ERROR);
  }

  public async reauthorize(_namespace: string, _key: string, signal?: AbortSignal): Promise<Result<void>> {
    signal?.throwIfAborted();
    return fail(INTERACTIVE_OAUTH_ERROR);
  }

  public async recover(
    handle: ConfigurationRecoveryHandle,
    signal?: AbortSignal
  ): Promise<Result<ConfigurationRecoveryOutcome>> {
    const { result, recoveryHandle } = await this._transport.send(
      { mode: "config", operation: "recover", application: this._applicationName, namespace: "", recoveryHandle: handle.export() },
      signal
    );
    if (!result.ok) return result;

    const status = BrokerIpcPayloadMapper.parseRecoveryStatus(result.value.recovery?.status);
    const progress = BrokerIpcPayloadMapper.createProgress("", "Replace", status);
    const nextHandle = BrokerIpcPayloadMapper.importOptionalHandle(recoveryHandle);
    return ok({ status, progress, ...(nextHandle !== undefined ? { recoveryHandle: nextHandle } : {}) });
  }

  private async writeNamespace<T>(
    namespace: string,
    value: T,
    replace: boolean,
    signal?: AbortSignal
  ): Promise<ConfigurationAttempt<void>> {
    signal?.throwIfAborted();
    const serRes = BrokerIpcPayloadMapper.serializePayload(value, "Namespace value cannot be undefined.");
    if (!serRes.ok) return new ConfigurationAttempt(serRes);

    const operation = replace ? "setNamespace" : "mergeNamespace";
    const kind = replace ? "Replace" : "Merge";
    const { result, recoveryHandle } = await this._transport.send(
      { mode: "config", operation, application: this._applicationName, namespace, value: serRes.value },
      signal
    );
    if (result.ok) return new ConfigurationAttempt(ok(undefined));

    const handle = BrokerIpcPayloadMapper.importOptionalHandle(recoveryHandle);
    return new ConfigurationAttempt(
      result,
      handle ? BrokerIpcPayloadMapper.createProgress(namespace, kind, "Unfinished") : undefined,
      handle
    );
  }

  private resolveWriteProvider(encrypted?: boolean, provider?: string): string | undefined {
    if (provider !== undefined && provider.trim().length > 0) return provider.trim();
    if (encrypted === true) return "aesLocal";
    if (encrypted === false) return "literal";
    return undefined;
  }
}

const _typeCheck: ConfigurationValuesStore = null as unknown as ConfigurationStoreBrokerIpc;
void _typeCheck;
