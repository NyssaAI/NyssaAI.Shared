// Responsibility: Administrative operations for reading manifest metadata, checking health, managing vault secrets, and managing applications and shared namespaces.
// Public interface:
// `-- ConfigurationManifestAdmin
//     +-- attachSharedNamespace(manifestPath, applicationName, namespace, lockTimeoutMs)
//     +-- checkHealth(manifestPath)
//     +-- deleteVaultSecret(manifestPath, vaultName, secretId, options)
//     +-- listApplicationNamespaces(manifestPath, applicationName)
//     +-- readManifest(manifestPath)
//     +-- registerSharedNamespace(manifestPath, namespace, filePath, lockTimeoutMs)
//     +-- removeApplication(manifestPath, applicationName, lockTimeoutMs)
//     +-- renameVaultSecret(manifestPath, vaultName, secretId, newKey, options)
//     +-- scanVault(manifestPath, vaultName, options)
//     +-- setApplication(manifestPath, applicationName, configurationDirectory, lockTimeoutMs, manifestLockTimeoutMs)
//     +-- setApplicationBrokerOverride(manifestPath, applicationName, useBroker, lockTimeoutMs)
//     +-- setBrokerPolicy(manifestPath, isEnabled, endpoint, lockTimeoutMs)
//     +-- shareNamespace(manifestPath, namespace, applicationName, sourceApplicationName, lockTimeoutMs)
//     `-- unshareNamespace(manifestPath, namespace, applicationName, lockTimeoutMs)

import * as fs from "node:fs";
import * as path from "node:path";
import { ok, fail, type Result } from "@nyssa-ai/result";
import type { ConfigurationRemoval } from "../values/ConfigurationRemoval.js";
import type { VaultSecretMetadata } from "../vault/VaultSecretMetadata.js";
import type { ApplicationManifestEntry } from "./ApplicationManifestEntry.js";
import { ConfigurationManifestReader } from "./ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "./ConfigurationManifestWriter.js";
import type { ManifestApplicationInfo } from "./ManifestApplicationInfo.js";
import type { ManifestBrokerInfo } from "./ManifestBrokerInfo.js";
import { ManifestBrokerWriter } from "./ManifestBrokerWriter.js";
import { ManifestDiagnostics } from "./ManifestDiagnostics.js";
import type { ManifestHealthReport } from "./ManifestHealthReport.js";
import { ManifestMutations } from "./ManifestMutations.js";
import type { ManifestNamespaceInfo } from "./ManifestNamespaceInfo.js";
import { ManifestNamespaceRegistry } from "./ManifestNamespaceRegistry.js";
import { ManifestNamespaceSharer } from "./ManifestNamespaceSharer.js";
import type { ManifestSnapshot } from "./ManifestSnapshot.js";
import type { ManifestVaultInfo } from "./ManifestVaultInfo.js";
import type { ScanVaultOptions } from "./ScanVaultOptions.js";
import { TimeSpanParser } from "./TimeSpanParser.js";
import type { VaultManifestEntry } from "./VaultManifestEntry.js";

function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * ConfigurationManifestAdmin provides administrative operations for reading manifest metadata,
 * inspecting health, scanning vault metadata, and managing applications and shared namespaces under lock.
 */
export class ConfigurationManifestAdmin {
  /** Reads manifest metadata without unsealing vault secrets. Returns an empty snapshot when absent. */
  public static readManifest(manifestPath: string): Result<ManifestSnapshot> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) {
      return ok({
        applications: [],
        keyVaults: [],
        namespaceRegistry: {},
        broker: { isEnabled: false, endpoint: undefined }
      });
    }

    const readRes = ConfigurationManifestReader.readManifest(fullPath);
    if (!readRes.ok) return readRes;

    const manifest = readRes.value;
    const globalBrokerEnabled = manifest.broker?.isEnabled ?? false;
    const applications: ManifestApplicationInfo[] = Object.entries(manifest.applications ?? {})
      .sort(([a], [b]) => compareOrdinal(a, b))
      .map(([appName, entry]) => this.toApplicationInfo(fullPath, appName, entry, globalBrokerEnabled));

    const keyVaults: ManifestVaultInfo[] = Object.entries(manifest.keyVaults ?? {})
      .sort(([a], [b]) => compareOrdinal(a, b))
      .map(([vaultName, entry]) => this.toVaultInfo(vaultName, entry));

    const namespaceRegistry: Record<string, string> = { ...(manifest.namespaceRegistry ?? {}) };
    const broker: ManifestBrokerInfo = {
      isEnabled: globalBrokerEnabled,
      endpoint: manifest.broker?.endpoint
    };
    return ok({ applications, keyVaults, namespaceRegistry, broker });
  }

  /**
   * Sets global configuration broker policy in the manifest under exclusive lock.
   */
  public static setBrokerPolicy(
    manifestPath: string,
    isEnabled: boolean,
    endpoint?: string | null,
    lockTimeoutMs?: number
  ): Result<void> {
    return ManifestBrokerWriter.setBrokerPolicy(manifestPath, isEnabled, endpoint, lockTimeoutMs);
  }

  /**
   * Sets or clears a per-application `useBroker` override in the manifest under exclusive lock.
   */
  public static setApplicationBrokerOverride(
    manifestPath: string,
    applicationName: string,
    useBroker: boolean | null,
    lockTimeoutMs?: number
  ): Result<void> {
    return ManifestBrokerWriter.setApplicationBrokerOverride(manifestPath, applicationName, useBroker, lockTimeoutMs);
  }

  /** Lists configuration namespaces owned by an application or opted into via `sharedNamespaces`. */
  public static listApplicationNamespaces(
    manifestPath: string,
    applicationName: string
  ): Result<readonly ManifestNamespaceInfo[]> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!applicationName || applicationName.trim().length === 0) {
      return fail("manifest: application name must not be blank", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    const readRes = ConfigurationManifestReader.readManifest(fullPath);
    if (!readRes.ok) return readRes;

    const section = readRes.value.applications?.[applicationName];
    if (!section) {
      return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");
    }
    const effectiveUseBroker = section.useBroker ?? readRes.value.broker?.isEnabled ?? false;
    if (!effectiveUseBroker && (!section.configurationDirectory || section.configurationDirectory.trim().length === 0)) {
      return fail(`manifest: the section for '${applicationName}' in '${fullPath}' names no configurationDirectory`, "NotFound");
    }

    const map = new Map<string, ManifestNamespaceInfo>();
    if (section.configurationDirectory && section.configurationDirectory.trim().length > 0) {
      const appDir = ConfigurationManifestReader.resolveDirectory(fullPath, section.configurationDirectory);
      if (fs.existsSync(appDir) && fs.statSync(appDir).isDirectory()) {
        for (const fileName of fs.readdirSync(appDir)) {
          if (!fileName.endsWith(".json")) continue;
          const name = fileName.slice(0, -".json".length);
          if (!name || name.startsWith(".") || name.toLowerCase() === "config-manifest") continue;
          const candidatePath = path.join(appDir, fileName);
          if (fs.statSync(candidatePath).isFile()) {
            map.set(name, { namespace: name, isShared: false, existsOnDisk: true });
          }
        }
      }
    }

    const registry = readRes.value.namespaceRegistry ?? {};
    for (const sharedName of section.sharedNamespaces ?? []) {
      const relPath = registry[sharedName];
      const resolvedFile = relPath ? ManifestNamespaceRegistry.resolvePath(fullPath, relPath) : undefined;
      const exists = Boolean(resolvedFile && fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile());
      map.set(sharedName, { namespace: sharedName, isShared: true, existsOnDisk: exists });
    }

    const sorted = [...map.values()].sort((a, b) => compareOrdinal(a.namespace, b.namespace));
    return ok(sorted);
  }

  /** Registers or updates a shared namespace file path in the manifest's root `namespaceRegistry`. */
  public static registerSharedNamespace(
    manifestPath: string,
    namespace: string,
    filePath: string,
    lockTimeoutMs?: number
  ): Result<void> {
    return ManifestNamespaceSharer.registerSharedNamespace(manifestPath, namespace, filePath, lockTimeoutMs);
  }

  /** Opts an application declared in the manifest into a registered shared namespace. */
  public static attachSharedNamespace(
    manifestPath: string,
    applicationName: string,
    namespace: string,
    lockTimeoutMs?: number
  ): Result<void> {
    return ManifestNamespaceSharer.attachSharedNamespace(manifestPath, applicationName, namespace, lockTimeoutMs);
  }

  /** Creates or updates an application section in the manifest and ensures its protected directory exists. */
  public static setApplication(
    manifestPath: string,
    applicationName: string,
    configurationDirectory?: string,
    lockTimeoutMs?: number,
    manifestLockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    return ManifestMutations.setApplication(
      manifestPath,
      applicationName,
      configurationDirectory,
      lockTimeoutMs,
      manifestLockTimeoutMs
    );
  }

  /** Removes an application section and cleans up unreferenced `namespaceRegistry` entries without deleting files. */
  public static removeApplication(
    manifestPath: string,
    applicationName: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    return ManifestMutations.removeApplication(manifestPath, applicationName, lockTimeoutMs);
  }

  /** Shares a namespace using managed `shared/<namespace>.json` storage, optionally promoting a source app's file. */
  public static shareNamespace(
    manifestPath: string,
    namespace: string,
    applicationName: string,
    sourceApplicationName?: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    return ManifestNamespaceSharer.shareNamespace(
      manifestPath,
      namespace,
      applicationName,
      sourceApplicationName,
      lockTimeoutMs
    );
  }

  /** Detaches a shared namespace from an application and prunes unreferenced `namespaceRegistry` entries. */
  public static unshareNamespace(
    manifestPath: string,
    namespace: string,
    applicationName: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    return ManifestNamespaceSharer.unshareNamespace(manifestPath, namespace, applicationName, lockTimeoutMs);
  }

  /** Inspects manifest existence, private-file permissions, schema validity, and entry counts without unsealing secrets. */
  public static checkHealth(manifestPath: string): Result<ManifestHealthReport> {
    return ManifestDiagnostics.checkHealth(manifestPath);
  }

  /** Unseals a named manifest vault and lists non-sensitive secret metadata sorted by key without exposing secret values. */
  public static async scanVault(
    manifestPath: string,
    vaultName: string,
    options?: ScanVaultOptions
  ): Promise<Result<readonly VaultSecretMetadata[]>> {
    return ManifestDiagnostics.scanVault(manifestPath, vaultName, options);
  }

  /** Unseals a named manifest vault and renames a secret's key in place by its provider-native identifier. */
  public static async renameVaultSecret(
    manifestPath: string,
    vaultName: string,
    secretId: string,
    newKey: string,
    options?: ScanVaultOptions
  ): Promise<Result<void>> {
    return ManifestDiagnostics.renameVaultSecret(manifestPath, vaultName, secretId, newKey, options);
  }

  /** Unseals a named manifest vault and deletes a secret directly by its provider-native identifier. */
  public static async deleteVaultSecret(
    manifestPath: string,
    vaultName: string,
    secretId: string,
    options?: ScanVaultOptions
  ): Promise<Result<ConfigurationRemoval>> {
    return ManifestDiagnostics.deleteVaultSecret(manifestPath, vaultName, secretId, options);
  }

  private static toApplicationInfo(
    manifestPath: string,
    name: string,
    entry: ApplicationManifestEntry,
    globalBrokerEnabled: boolean
  ): ManifestApplicationInfo {
    let lockTimeoutMs = entry.lockTimeoutMs;
    if (lockTimeoutMs === undefined && entry.lockTimeout !== undefined) {
      if (typeof entry.lockTimeout === "number" && entry.lockTimeout > 0) {
        lockTimeoutMs = Math.round(entry.lockTimeout);
      } else if (typeof entry.lockTimeout === "string") {
        const parsedInt = Number(entry.lockTimeout);
        if (Number.isInteger(parsedInt) && parsedInt > 0) {
          lockTimeoutMs = parsedInt;
        } else {
          const spanRes = TimeSpanParser.parse(entry.lockTimeout);
          if (spanRes.ok) lockTimeoutMs = spanRes.value;
        }
      }
    }

    const effectiveUseBroker = entry.useBroker ?? globalBrokerEnabled;
    return {
      name,
      configurationDirectory:
        entry.configurationDirectory && entry.configurationDirectory.trim().length > 0
          ? ConfigurationManifestReader.resolveDirectory(manifestPath, entry.configurationDirectory)
          : "",
      ...(lockTimeoutMs !== undefined ? { lockTimeoutMs } : {}),
      sharedNamespaces: [...(entry.sharedNamespaces ?? [])],
      ...(typeof entry.useBroker === "boolean" ? { useBroker: entry.useBroker } : {}),
      effectiveUseBroker
    };
  }

  private static toVaultInfo(name: string, entry: VaultManifestEntry): ManifestVaultInfo {
    return {
      name,
      kind: entry.kind,
      ...(entry.endpoint !== undefined ? { endpoint: entry.endpoint } : {}),
      ...(entry.credential !== undefined ? { credential: entry.credential } : {}),
      ...(entry.cacheTTLSeconds !== undefined ? { cacheTtlSeconds: entry.cacheTTLSeconds } : {}),
      settings: { ...(entry.settings ?? {}) },
      secretKeyNames: Object.keys(entry.secrets ?? {}).sort(compareOrdinal)
    };
  }
}
