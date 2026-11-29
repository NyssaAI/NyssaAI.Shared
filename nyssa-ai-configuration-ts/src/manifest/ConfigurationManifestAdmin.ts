// Responsibility: Administrative operations for reading manifest metadata and managing registered shared namespaces.
// Public interface:
// `-- ConfigurationManifestAdmin
//     +-- attachSharedNamespace(manifestPath, applicationName, namespace, lockTimeoutMs)
//     +-- listApplicationNamespaces(manifestPath, applicationName)
//     +-- readManifest(manifestPath)
//     `-- registerSharedNamespace(manifestPath, namespace, filePath, lockTimeoutMs)

import * as fs from "node:fs";
import * as path from "node:path";
import { getLogger } from "@nyssa-ai/logging";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { DirectorySafety } from "../fileSecurity/DirectorySafety.js";
import { ProtectedFileSystem } from "../fileSecurity/ProtectedFileSystem.js";
import type { ApplicationManifestEntry } from "./ApplicationManifestEntry.js";
import type { ConfigurationManifest } from "./ConfigurationManifest.js";
import { ConfigurationManifestReader } from "./ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "./ConfigurationManifestWriter.js";
import type { ManifestApplicationInfo } from "./ManifestApplicationInfo.js";
import { ManifestFileLock } from "./ManifestFileLock.js";
import type { ManifestNamespaceInfo } from "./ManifestNamespaceInfo.js";
import { ManifestNamespaceRegistry } from "./ManifestNamespaceRegistry.js";
import type { ManifestSnapshot } from "./ManifestSnapshot.js";
import type { ManifestVaultInfo } from "./ManifestVaultInfo.js";
import { TimeSpanParser } from "./TimeSpanParser.js";
import type { VaultManifestEntry } from "./VaultManifestEntry.js";

const adminLogger = getLogger("nyssa_ai_configuration.manifest_admin");

function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * ConfigurationManifestAdmin provides administrative operations for reading manifest metadata
 * and registering or attaching shared namespaces under exclusive manifest locking.
 */
export class ConfigurationManifestAdmin {
  /**
   * Reads manifest metadata without unsealing vault secrets. Returns an empty snapshot when absent.
   */
  public static readManifest(manifestPath: string): Result<ManifestSnapshot> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) {
      return ok({ applications: [], keyVaults: [], namespaceRegistry: {} });
    }

    const readRes = ConfigurationManifestReader.readManifest(fullPath);
    if (!readRes.ok) return readRes;

    const manifest = readRes.value;
    const applications: ManifestApplicationInfo[] = Object.entries(manifest.applications ?? {})
      .sort(([a], [b]) => compareOrdinal(a, b))
      .map(([appName, entry]) => this.toApplicationInfo(fullPath, appName, entry));

    const keyVaults: ManifestVaultInfo[] = Object.entries(manifest.keyVaults ?? {})
      .sort(([a], [b]) => compareOrdinal(a, b))
      .map(([vaultName, entry]) => this.toVaultInfo(vaultName, entry));

    const namespaceRegistry: Record<string, string> = { ...(manifest.namespaceRegistry ?? {}) };
    return ok({ applications, keyVaults, namespaceRegistry });
  }

  /**
   * Lists configuration namespaces owned by an application or opted into via `sharedNamespaces`.
   */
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
    if (!section.configurationDirectory || section.configurationDirectory.trim().length === 0) {
      return fail(`manifest: the section for '${applicationName}' in '${fullPath}' names no configurationDirectory`, "NotFound");
    }

    const map = new Map<string, ManifestNamespaceInfo>();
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

  /**
   * Registers or updates a shared namespace file path in the manifest's root `namespaceRegistry`.
   */
  public static registerSharedNamespace(
    manifestPath: string,
    namespace: string,
    filePath: string,
    lockTimeoutMs?: number
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!ManifestNamespaceRegistry.isValidNamespaceName(namespace)) {
      return fail(`manifest: '${namespace}' is not a valid namespace identifier`, "Validation");
    }
    if (!filePath || filePath.trim().length === 0 || /[\x00-\x1F\x7F]/.test(filePath)) {
      return fail("manifest: shared namespace file path was blank or contained control characters", "Validation");
    }
    const timeoutMs = lockTimeoutMs ?? ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS;
    if (timeoutMs <= 0) {
      return fail("manifest: lockTimeoutMs must be a positive integer", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    const resolvedTarget = ManifestNamespaceRegistry.resolvePath(fullPath, filePath);
    const matchesManifest =
      process.platform === "win32"
        ? resolvedTarget.toLowerCase() === fullPath.toLowerCase()
        : resolvedTarget === fullPath;
    if (matchesManifest) {
      return fail("manifest: shared namespace target cannot equal manifest path", "Validation");
    }

    const parentDir = path.dirname(fullPath);
    const dirRes = ProtectedFileSystem.createDirectory(parentDir);
    if (!dirRes.ok) return dirRes;
    const safeRes = DirectorySafety.verify(parentDir);
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, timeoutMs, () => {
      let manifest: ConfigurationManifest = {
        version: ConfigurationManifestReader.SUPPORTED_VERSION,
        applications: {}
      };
      if (fs.existsSync(fullPath)) {
        const existing = ConfigurationManifestReader.readManifest(fullPath);
        if (!existing.ok) return existing;
        manifest = existing.value;
      }

      const updatedRegistry: Record<string, string> = {
        ...(manifest.namespaceRegistry ?? {}),
        [namespace]: filePath
      };
      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({
          ...manifest,
          namespaceRegistry: updatedRegistry
        })
      );
      if (writeRes.ok) {
        adminLogger.debug("Registered shared namespace {namespace}", { namespace }, "manifest.registerSharedNamespace");
      }
      return writeRes;
    });
  }

  /**
   * Opts an application declared in the manifest into a registered shared namespace.
   */
  public static attachSharedNamespace(
    manifestPath: string,
    applicationName: string,
    namespace: string,
    lockTimeoutMs?: number
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!applicationName || applicationName.trim().length === 0) {
      return fail("manifest: application name must not be blank", "Validation");
    }
    if (!ManifestNamespaceRegistry.isValidNamespaceName(namespace)) {
      return fail(`manifest: '${namespace}' is not a valid namespace identifier`, "Validation");
    }
    const timeoutMs = lockTimeoutMs ?? ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS;
    if (timeoutMs <= 0) {
      return fail("manifest: lockTimeoutMs must be a positive integer", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) {
      return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
    }

    const safeRes = DirectorySafety.verify(path.dirname(fullPath));
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, timeoutMs, () => {
      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const registry = manifest.namespaceRegistry ?? {};
      if (!Object.prototype.hasOwnProperty.call(registry, namespace)) {
        return fail(`manifest: '${namespace}' missing from namespaceRegistry`, "NotFound");
      }

      const apps = manifest.applications ?? {};
      const section = apps[applicationName];
      if (!section) {
        return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");
      }

      const current = section.sharedNamespaces ?? [];
      if (current.includes(namespace)) {
        return ok(undefined);
      }

      const updatedApps: Record<string, ApplicationManifestEntry> = {
        ...apps,
        [applicationName]: { ...section, sharedNamespaces: [...current, namespace] }
      };
      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({
          ...manifest,
          applications: updatedApps
        })
      );
      if (writeRes.ok) {
        adminLogger.debug("Attached shared namespace {namespace} to {applicationName}", { namespace, applicationName }, "manifest.attachSharedNamespace");
      }
      return writeRes;
    });
  }

  private static toApplicationInfo(
    manifestPath: string,
    name: string,
    entry: ApplicationManifestEntry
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

    return {
      name,
      configurationDirectory:
        entry.configurationDirectory && entry.configurationDirectory.trim().length > 0
          ? ConfigurationManifestReader.resolveDirectory(manifestPath, entry.configurationDirectory)
          : "",
      ...(lockTimeoutMs !== undefined ? { lockTimeoutMs } : {}),
      sharedNamespaces: [...(entry.sharedNamespaces ?? [])]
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
