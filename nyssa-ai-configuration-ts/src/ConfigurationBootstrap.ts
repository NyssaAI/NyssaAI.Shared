// Responsibility: Bootstrap helper resolving manifest settings, protected directories, master keys, and external vault providers.
// Public interface:
// `-- ConfigurationBootstrap
//     +-- computeLocalKeyAccount(applicationName, manifestPath)
//     +-- createClientBackend(options)
//     +-- createStore(options)
//     +-- inferApplicationName()
//     +-- resolveKeyring(configurationDirectory, options)
//     `-- resolveManifestKeyring(manifestPath, options)

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationManifestReader } from "./manifest/ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "./manifest/ConfigurationManifestWriter.js";
import { ManifestVaultBuilder } from "./manifest/ManifestVaultBuilder.js";
import { ManifestVaultUnsealer } from "./manifest/ManifestVaultUnsealer.js";
import { KeyringDefault } from "./keyring/KeyringDefault.js";
import { KeyringOsPlatform } from "./keyring/KeyringOsPlatform.js";
import { KeyringProtectedFile } from "./keyring/KeyringProtectedFile.js";
import { KeyringSystemdCreds } from "./keyring/KeyringSystemdCreds.js";
import { ConfigurationCipherAesGcm } from "./encryption/ConfigurationCipherAesGcm.js";
import { ConfigurationRecoveryTokenProtector } from "./recovery/ConfigurationRecoveryTokenProtector.js";
import { ConfigurationStore } from "./values/ConfigurationStore.js";
import { ConfigurationStoreBrokerIpc } from "./values/ConfigurationStoreBrokerIpc.js";
import type { ConfigurationValuesStore } from "./values/ConfigurationValuesStore.js";
import { SharedNamespaceCipherResolver } from "./values/SharedNamespaceCipherResolver.js";
import { BrokerIpcTransport } from "./values/BrokerIpcTransport.js";
import { ProtectedFileSystem } from "./fileSecurity/ProtectedFileSystem.js";
import { DirectorySafety } from "./fileSecurity/DirectorySafety.js";
import { SecretCacheInMemory } from "./vault/SecretCacheInMemory.js";
import type { ConfigurationOptions } from "./ConfigurationOptions.js";
import type { IKeyring } from "./keyring/IKeyring.js";
import type { SecretCache } from "./vault/SecretCache.js";

/**
 * ConfigurationBootstrap resolves manifest sections, verifies directory safety,
 * initializes the AES-256-GCM cipher from the keyring, and wires external vault providers.
 */
export class ConfigurationBootstrap {
  /**
   * Computes the directory-scoped keyring account name (`<app>@local:<16-hex>`) for Local Application Manifests.
   */
  public static computeLocalKeyAccount(applicationName: string, manifestPath: string): string {
    let manifestDir = path.resolve(path.dirname(manifestPath)).replace(/\\/g, "/").replace(/\/+$/, "");
    if (process.platform === "win32") {
      manifestDir = manifestDir.toLowerCase();
    }
    const hex16 = crypto.createHash("sha256").update(manifestDir, "utf8").digest("hex").slice(0, 16);
    return `${applicationName}@local:${hex16}`;
  }

  /**
   * Creates either a broker IPC backend or a local encrypted ConfigurationStore according to manifest and broker policy.
   */
  public static async createClientBackend(
    options?: ConfigurationOptions
  ): Promise<
    Result<{
      readonly applicationName: string;
      readonly configurationDirectory: string;
      readonly store: ConfigurationValuesStore;
      readonly keyring?: IKeyring | undefined;
    }>
  > {
    const resolvedOptions = options ?? {};
    const applicationName =
      resolvedOptions.applicationName && resolvedOptions.applicationName.trim().length > 0
        ? resolvedOptions.applicationName.trim()
        : this.inferApplicationName();

    if (!applicationName || applicationName.trim().length === 0) {
      return fail("applicationName must be specified.", "Validation");
    }

    const { manifestPath, isLocalManifest } = ConfigurationManifestReader.resolveEffectiveManifestPath({
      configManifest: resolvedOptions.configManifest,
      allowLocalManifestDiscovery: resolvedOptions.allowLocalManifestDiscovery,
      runtimeRoot: resolvedOptions.runtimeRoot
    });

    const bypassBroker = resolvedOptions.bypassBroker ?? false;
    let readRes = ConfigurationManifestReader.readApplication(manifestPath, applicationName, bypassBroker);
    if (!readRes.ok && readRes.category === "NotFound" && (resolvedOptions.autoProvisionApplication ?? true)) {
      const defaultDir =
        resolvedOptions.configDirectory && resolvedOptions.configDirectory.trim().length > 0
          ? path.resolve(resolvedOptions.configDirectory)
          : path.join(path.dirname(manifestPath), applicationName);

      const writeRes = ConfigurationManifestWriter.setConfigurationDirectory(
        manifestPath,
        applicationName,
        defaultDir,
        resolvedOptions.lockTimeoutMs
      );
      if (!writeRes.ok) {
        return fail(`Failed to provision manifest section: ${writeRes.error}`, writeRes.category ?? "Forbidden");
      }
      readRes = ConfigurationManifestReader.readApplication(manifestPath, applicationName, bypassBroker);
    }
    if (!readRes.ok) return readRes;

    const settings = readRes.value;
    const lockTimeoutMs = resolvedOptions.lockTimeoutMs ?? settings.lockTimeoutMs;

    if (settings.effectiveUseBroker === true) {
      const endpoint = BrokerIpcTransport.resolveEndpoint(settings.brokerEndpoint);
      const brokerStore = new ConfigurationStoreBrokerIpc(applicationName, endpoint, lockTimeoutMs);
      return ok({
        applicationName,
        configurationDirectory: settings.configurationDirectory,
        store: brokerStore
      });
    }

    return this.createLocalStore(
      resolvedOptions,
      applicationName,
      manifestPath,
      isLocalManifest,
      settings.configurationDirectory,
      lockTimeoutMs,
      settings.keyVaults ?? {},
      settings.namespaceFiles ?? {}
    );
  }

  public static async createStore(
    options?: ConfigurationOptions
  ): Promise<
    Result<{
      readonly applicationName: string;
      readonly configurationDirectory: string;
      readonly store: ConfigurationStore;
      readonly keyring: IKeyring;
    }>
  > {
    const backendRes = await this.createClientBackend(options);
    if (!backendRes.ok) return backendRes;
    if (!(backendRes.value.store instanceof ConfigurationStore) || backendRes.value.keyring === undefined) {
      return fail(
        "ConfigurationBootstrap.createStore cannot be used when broker routing is active; use ConfigurationClient.initialize.",
        "Validation"
      );
    }
    return ok({
      applicationName: backendRes.value.applicationName,
      configurationDirectory: backendRes.value.configurationDirectory,
      store: backendRes.value.store,
      keyring: backendRes.value.keyring
    });
  }

  private static async createLocalStore(
    resolvedOptions: ConfigurationOptions,
    applicationName: string,
    manifestPath: string,
    isLocalManifest: boolean,
    configDir: string,
    lockTimeoutMs: number,
    manifestKeyVaults: Readonly<Record<string, import("./manifest/VaultManifestEntry.js").VaultManifestEntry>>,
    namespaceFiles: Readonly<Record<string, string>>
  ): Promise<
    Result<{
      readonly applicationName: string;
      readonly configurationDirectory: string;
      readonly store: ConfigurationStore;
      readonly keyring: IKeyring;
    }>
  > {
    const codeVaultsRes = ManifestVaultUnsealer.collectProgrammaticVaults(resolvedOptions);
    if (!codeVaultsRes.ok) return codeVaultsRes;

    const dirRes = ProtectedFileSystem.createDirectory(configDir);
    if (!dirRes.ok) return dirRes;
    const dirSafe = DirectorySafety.verify(configDir);
    if (!dirSafe.ok) return dirSafe;

    const keyAccount = isLocalManifest
      ? this.computeLocalKeyAccount(applicationName, manifestPath)
      : applicationName;

    const keyring = this.resolveKeyring(configDir, {
      ...resolvedOptions,
      applicationName: keyAccount,
      configManifest: manifestPath
    });
    const keyRes = await KeyringDefault.getOrCreateKey(keyAccount, keyring);
    if (!keyRes.ok) return keyRes;

    const keyBuf = keyRes.value;
    const cipherRes = ConfigurationCipherAesGcm.create(keyBuf);
    const recoveryProtector = new ConfigurationRecoveryTokenProtector(keyBuf, applicationName, configDir);
    keyBuf.fill(0);
    if (!cipherRes.ok) return cipherRes;

    const effectiveVaultsRes = await ManifestVaultUnsealer.resolveEffectiveVaults(
      codeVaultsRes.value,
      manifestKeyVaults,
      () =>
        resolvedOptions.manifestKeyring ??
        resolvedOptions.keyring ??
        this.resolveManifestKeyring(manifestPath, { ...resolvedOptions, configDirectory: configDir })
    );
    if (!effectiveVaultsRes.ok) return effectiveVaultsRes;

    const sharedSecretCache: SecretCache =
      resolvedOptions.secretCache ?? new SecretCacheInMemory(resolvedOptions.clock);
    let storeRef: ConfigurationStore | undefined;
    const builtRes = ManifestVaultBuilder.buildProviders(
      effectiveVaultsRes.value,
      resolvedOptions,
      sharedSecretCache,
      async (vaultName, sig) => {
        if (!storeRef) return fail("ConfigurationStore is not yet initialized.", "Unavailable");
        return storeRef.resolveVaultCredential(vaultName, sig);
      }
    );
    if (!builtRes.ok) return builtRes;

    const sharedNamespaces = new Set(Object.keys(namespaceFiles));
    const sharedCipherResolver =
      sharedNamespaces.size > 0
        ? SharedNamespaceCipherResolver.createResolver(sharedNamespaces, keyring)
        : undefined;

    const store = new ConfigurationStore(configDir, lockTimeoutMs, cipherRes.value, {
      vaultProviders: builtRes.value.vaultProviders,
      vaultCredentials: builtRes.value.vaultCredentials,
      vaultAuth: builtRes.value.vaultAuth,
      oauthClient: resolvedOptions.oauthClient,
      browserLauncher: resolvedOptions.browserLauncher,
      clock: resolvedOptions.clock,
      recoveryProtector,
      namespaceFiles,
      secretCache: sharedSecretCache,
      sharedCipherResolver
    });
    storeRef = store;

    return ok({ applicationName, configurationDirectory: configDir, store, keyring });
  }

  public static resolveKeyring(configurationDirectory: string, options?: ConfigurationOptions): IKeyring {
    if (options?.keyring !== undefined) return options.keyring;
    if (KeyringSystemdCreds.isAvailable()) return new KeyringSystemdCreds(options?.systemdCredentialName);

    const manifestDir =
      options?.configManifest && options.configManifest.trim().length > 0
        ? path.dirname(path.resolve(options.configManifest))
        : undefined;

    if (fs.existsSync(path.join(configurationDirectory, KeyringProtectedFile.KEY_FILENAME))) {
      return new KeyringProtectedFile(configurationDirectory, manifestDir);
    }

    if (process.platform === "linux") {
      const accountName =
        options?.applicationName && options.applicationName.trim().length > 0
          ? options.applicationName.trim()
          : this.inferApplicationName();
      if (KeyringOsPlatform.hasLinuxCredentialFile(KeyringDefault.SERVICE_NAME, accountName)) {
        return new KeyringOsPlatform();
      }
    }

    if (this.isHeadlessOrContainerEnvironment()) {
      return new KeyringProtectedFile(configurationDirectory, manifestDir);
    }

    return new KeyringOsPlatform();
  }

  public static resolveManifestKeyring(manifestPath: string, options?: ConfigurationOptions): IKeyring {
    if (options?.manifestKeyring !== undefined) return options.manifestKeyring;
    if (options?.keyring !== undefined) return options.keyring;
    if (KeyringSystemdCreds.isAvailable()) return new KeyringSystemdCreds();

    const manifestDir = path.dirname(path.resolve(manifestPath));
    const configDir =
      options?.configDirectory && options.configDirectory.trim().length > 0
        ? path.resolve(options.configDirectory)
        : manifestDir;

    if (fs.existsSync(path.join(manifestDir, KeyringProtectedFile.MANIFEST_KEY_FILENAME))) {
      return new KeyringProtectedFile(configDir, manifestDir);
    }

    if (
      process.platform === "linux" &&
      KeyringOsPlatform.hasLinuxCredentialFile(KeyringDefault.SERVICE_NAME, KeyringDefault.MANIFEST_ACCOUNT)
    ) {
      return new KeyringOsPlatform();
    }

    if (this.isHeadlessOrContainerEnvironment()) {
      return new KeyringProtectedFile(configDir, manifestDir);
    }

    return new KeyringOsPlatform();
  }

  public static inferApplicationName(): string {
    try {
      const pkgPath = path.resolve(process.cwd(), "package.json");
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: unknown };
        if (typeof parsed.name === "string" && parsed.name.trim().length > 0) {
          const base = parsed.name.includes("/") ? parsed.name.split("/").pop()! : parsed.name;
          const sanitized = base.replace(/[^A-Za-z0-9._-]/g, "");
          if (sanitized.length > 0) return sanitized;
        }
      }
    } catch {
      // fall through
    }
    return "NyssaApp";
  }

  private static isHeadlessOrContainerEnvironment(): boolean {
    const envConfigDir = process.env["NYSSA_CONFIG_DIR"];
    if (envConfigDir && envConfigDir.trim().length > 0) return true;
    if (fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv")) return true;
    return (
      process.platform === "linux" &&
      !process.env["DBUS_SESSION_BUS_ADDRESS"] &&
      !process.env["DISPLAY"] &&
      !process.env["WAYLAND_DISPLAY"]
    );
  }
}
