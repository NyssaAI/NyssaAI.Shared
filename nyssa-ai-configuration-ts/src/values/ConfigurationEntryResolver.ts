// Responsibility: Entry sealing, unsealing, provider resolution, circular credential checks, cache eviction, and journal replay for ConfigurationStore.
// Public interface:
// `-- ConfigurationEntryResolver
//     +-- canonicalProvider(provider)
//     +-- checkCircularCredential(providerName, namespace, key)
//     +-- clearCache()
//     +-- getAvailableSecretProviders()
//     +-- getDocument(namespace)
//     +-- getDocumentPath(namespace)
//     +-- invokeWriteInterceptor(namespace)
//     +-- journalManager
//     +-- new(configurationDirectory, lockTimeoutMs, cipher, vaultProviders, vaultCredentials, oauthManager, journalManager, namespaceFiles, secretCache, sharedCipherResolver)
//     +-- normalizeProviderName(entry)
//     +-- oauthManager
//     +-- prepareEntryForProvider(namespace, key, value, providerName, signal)
//     +-- replayPendingJournalsIfPresent(namespace, signal, expectedOperationId)
//     +-- resolveEntryValue(namespace, key, entry, signal)
//     +-- sealLocalValue(serializedString, namespace, key, isJson, providerName)
//     +-- setDocumentWriteInterceptor(interceptor)
//     +-- validateNamespaceAndKey(namespace, key)
//     `-- vaultProviders

import * as path from "node:path";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationDocumentLocalFile } from "./ConfigurationDocumentLocalFile.js";
import { OAuthTokenManager } from "../oauth/OAuthTokenManager.js";
import { PendingJournalManager } from "../recovery/PendingJournalManager.js";
import { PendingJournalReplayer } from "../recovery/PendingJournalReplayer.js";
import {
  SharedNamespaceCipherResolver
} from "./SharedNamespaceCipherResolver.js";
import type { SharedCipherResolver } from "./SharedCipherResolver.js";
import type { ConfigurationValue } from "./ConfigurationValue.js";
import type { IConfigurationCipher } from "../encryption/IConfigurationCipher.js";
import type { IVaultProvider } from "../vault/IVaultProvider.js";
import type { SecretCache } from "../vault/SecretCache.js";
import { VaultProviderCaching } from "../vault/VaultProviderCaching.js";

/**
 * ConfigurationEntryResolver encapsulates provider normalization, cipher sealing/unsealing,
 * external vault secret resolution, OAuth token refresh delegation, cache eviction, and pending journal replay.
 */
export class ConfigurationEntryResolver {
  public readonly vaultProviders: ReadonlyMap<string, IVaultProvider>;
  public readonly oauthManager: OAuthTokenManager;
  public readonly journalManager: PendingJournalManager;

  private readonly _configurationDirectory: string;
  private readonly _namespaceFiles: Readonly<Record<string, string>>;
  private readonly _lockTimeoutMs: number;
  private readonly _cipher?: IConfigurationCipher | undefined;
  private readonly _vaultCredentials: ReadonlyMap<string, { readonly namespace: string; readonly key: string }>;
  private readonly _secretCache?: SecretCache | undefined;
  private readonly _sharedCipherResolver?: SharedCipherResolver | undefined;
  private _documentWriteInterceptor?: ((namespace: string) => Result<void>) | undefined;

  public constructor(
    configurationDirectory: string,
    lockTimeoutMs: number,
    cipher: IConfigurationCipher | undefined,
    vaultProviders: ReadonlyMap<string, IVaultProvider>,
    vaultCredentials: ReadonlyMap<string, { readonly namespace: string; readonly key: string }>,
    oauthManager: OAuthTokenManager,
    journalManager: PendingJournalManager,
    namespaceFiles: Readonly<Record<string, string>> = {},
    secretCache?: SecretCache | undefined,
    sharedCipherResolver?: SharedCipherResolver | undefined
  ) {
    this._configurationDirectory = configurationDirectory;
    this._namespaceFiles = namespaceFiles;
    this._lockTimeoutMs = lockTimeoutMs;
    this._cipher = cipher;
    this.vaultProviders = vaultProviders;
    this._vaultCredentials = vaultCredentials;
    this.oauthManager = oauthManager;
    this.journalManager = journalManager;
    this._secretCache = secretCache;
    this._sharedCipherResolver = sharedCipherResolver;
  }

  public clearCache(): void {
    if (this._secretCache !== undefined) {
      try {
        const res = this._secretCache.clear();
        if (res instanceof Promise) {
          void res.catch(() => {});
        }
      } catch {
        // Fail-open on cache backend errors
      }
    }
    for (const provider of this.vaultProviders.values()) {
      if (provider instanceof VaultProviderCaching) {
        void provider.clearCache();
      }
    }
  }

  public setDocumentWriteInterceptor(interceptor?: (namespace: string) => Result<void>): void {
    this._documentWriteInterceptor = interceptor;
  }

  public invokeWriteInterceptor(namespace: string): Result<void> {
    return this._documentWriteInterceptor ? this._documentWriteInterceptor(namespace) : ok(undefined);
  }

  public getAvailableSecretProviders(): readonly string[] {
    const list = ["aesLocal", "literal"];
    for (const key of this.vaultProviders.keys()) {
      if (!list.includes(key)) list.push(key);
    }
    return list;
  }

  public getDocumentPath(namespace: string): string {
    return this._namespaceFiles[namespace] ?? path.join(this._configurationDirectory, `${namespace}.json`);
  }

  public getDocument(namespace: string): ConfigurationDocumentLocalFile {
    return new ConfigurationDocumentLocalFile(this.getDocumentPath(namespace), this._lockTimeoutMs);
  }

  public validateNamespaceAndKey(namespace: string, key: string): Result<void> {
    const nsRes = ConfigurationDocumentLocalFile.validateSegment(namespace, "namespace");
    return nsRes.ok ? ConfigurationDocumentLocalFile.validateSegment(key, "key") : nsRes;
  }

  public normalizeProviderName(entry?: ConfigurationValue): string {
    if (!entry) return "Default";
    if (entry.provider && entry.provider.trim().length > 0 && entry.provider !== "Default") {
      return entry.provider;
    }
    return entry.encrypted ? "aesLocal" : "Default";
  }

  public canonicalProvider(provider?: string): string {
    if (!provider || provider.trim().length === 0 || provider === "Default" || provider.toLowerCase() === "literal") {
      return "Default";
    }
    return provider.trim();
  }

  public checkCircularCredential(providerName: string, namespace: string, key: string): Result<void> {
    if (providerName === "Default" || providerName === "literal" || providerName === "aesLocal" || providerName === "oauth") {
      return ok(undefined);
    }
    const cred = this._vaultCredentials.get(providerName);
    if (cred && cred.namespace === namespace && cred.key === key) {
      return fail(
        `configuration: circular credential: '${namespace}/${key}' is the credential provider '${providerName}' authenticates with, so it cannot be stored in '${providerName}' — reading the vault would require reading the vault`,
        "Conflict"
      );
    }
    return ok(undefined);
  }

  public async sealLocalValue(
    serializedString: string,
    namespace: string,
    key: string,
    isJson: boolean,
    providerName: string = "aesLocal"
  ): Promise<Result<ConfigurationValue>> {
    const sealRes =
      providerName === "oauth"
        ? this._cipher
          ? this._cipher.seal(serializedString, namespace, key)
          : fail("Cannot encrypt entry: no cipher configured.", "Unavailable")
        : await SharedNamespaceCipherResolver.sealAesLocalValue(
            this._cipher,
            this._sharedCipherResolver,
            serializedString,
            namespace,
            key
          );
    if (!sealRes.ok) return sealRes;
    return ok({
      value: sealRes.value,
      encrypted: true,
      provider: providerName === "oauth" ? "oauth" : "aesLocal",
      ...(isJson ? { json: true } : {})
    });
  }

  public async resolveEntryValue(
    namespace: string,
    key: string,
    entry: ConfigurationValue,
    signal?: AbortSignal
  ): Promise<Result<unknown>> {
    signal?.throwIfAborted();
    const providerName = this.normalizeProviderName(entry);

    if (providerName === "Default" || providerName === "literal") {
      if (entry.json && typeof entry.value === "string") {
        return this.parseJsonValue(namespace, key, entry.value);
      }
      return ok(entry.value);
    }

    if (providerName === "aesLocal" || providerName === "oauth") {
      if (!this._cipher) return fail("Cannot decrypt entry: no cipher configured.", "Unavailable");
      if (typeof entry.value !== "string") return fail("Encrypted entry must carry a string payload.", "Validation");

      const openRes =
        providerName === "oauth"
          ? this._cipher.open(entry.value, namespace, key)
          : await SharedNamespaceCipherResolver.openAesLocalValue(
              this._cipher,
              this._sharedCipherResolver,
              entry.value,
              namespace,
              key
            );
      if (!openRes.ok) return openRes;

      if (providerName === "oauth" || OAuthTokenManager.isOAuthGrantPayload(openRes.value)) {
        const doc = this.getDocument(namespace);
        return this.oauthManager.resolveGrantAccessToken(
          namespace,
          key,
          entry,
          async (updatedEntry) => {
            const interceptRes = this.invokeWriteInterceptor(namespace);
            if (!interceptRes.ok) return interceptRes;
            return doc.modify((curr) => {
              curr[key] = updatedEntry;
              return ok(curr);
            }, signal);
          },
          signal
        );
      }

      return entry.json ? this.parseJsonValue(namespace, key, openRes.value) : openRes;
    }

    const vault = this.vaultProviders.get(providerName);
    if (!vault) return fail(`Configuration provider '${providerName}' is not registered.`, "Validation");

    const secretName = typeof entry.value === "string" ? entry.value : `${namespace}/${key}`;
    const secretRes = await vault.getSecret(secretName, signal);
    if (!secretRes.ok) return secretRes;

    return entry.json ? this.parseJsonValue(namespace, key, secretRes.value) : secretRes;
  }

  public async prepareEntryForProvider(
    namespace: string,
    key: string,
    value: unknown,
    providerName: string,
    signal?: AbortSignal
  ): Promise<
    Result<{
      readonly entry: ConfigurationValue;
      readonly vaultWrite?:
        | { readonly provider: string; readonly secretName: string; readonly value: string }
        | undefined;
    }>
  > {
    signal?.throwIfAborted();
    if (providerName === "Default" || providerName === "literal") {
      return ok({ entry: { value } });
    }

    const isJson = typeof value !== "string";
    const serializedString = isJson ? JSON.stringify(value) : (value as string);

    if (providerName === "aesLocal" || providerName === "oauth") {
      const sealed = await this.sealLocalValue(serializedString, namespace, key, isJson, providerName);
      if (!sealed.ok) return sealed;
      return ok({ entry: sealed.value });
    }

    if (!this.vaultProviders.has(providerName)) {
      return fail(`Configuration provider '${providerName}' is not registered.`, "Validation");
    }

    const pointer = `${namespace}/${key}`;
    return ok({
      entry: { value: pointer, provider: providerName, ...(isJson ? { json: true } : {}) },
      vaultWrite: { provider: providerName, secretName: pointer, value: serializedString }
    });
  }

  public async replayPendingJournalsIfPresent(
    namespace: string,
    signal?: AbortSignal,
    expectedOperationId?: string
  ): Promise<Result<void>> {
    return PendingJournalReplayer.replayPendingJournalsIfPresent(
      this.journalManager,
      this.getDocument(namespace),
      this.getDocumentPath(namespace),
      this.vaultProviders,
      (ns) => this.invokeWriteInterceptor(ns),
      namespace,
      signal,
      expectedOperationId
    );
  }

  private parseJsonValue(namespace: string, key: string, raw: string): Result<unknown> {
    try {
      return ok(JSON.parse(raw));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(`Failed to deserialize JSON value for '${namespace}/${key}': ${message}`, "Validation");
    }
  }
}
