// Responsibility: Execute cross-process locked CRUD mutations on manifest application sections.
// Public interface:
// `-- ManifestMutations
//     +-- removeApplication(manifestPath, applicationName, lockTimeoutMs)
//     `-- setApplication(manifestPath, applicationName, configurationDirectory, lockTimeoutMs, manifestLockTimeoutMs)

import * as fs from "node:fs";
import * as path from "node:path";
import { getLogger } from "@nyssa-ai/logging";
import { fail, type Result } from "@nyssa-ai/result";
import { DirectorySafety } from "../fileSecurity/DirectorySafety.js";
import { ProtectedFileSystem } from "../fileSecurity/ProtectedFileSystem.js";
import type { ApplicationManifestEntry } from "./ApplicationManifestEntry.js";
import type { ConfigurationManifest } from "./ConfigurationManifest.js";
import { ConfigurationManifestReader } from "./ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "./ConfigurationManifestWriter.js";
import { ManifestFileLock } from "./ManifestFileLock.js";

const mutationsLogger = getLogger("nyssa_ai_configuration.manifest_admin");

function isValidApplicationName(applicationName: string): boolean {
  return (
    applicationName.trim().length > 0 &&
    applicationName !== "." &&
    applicationName !== ".." &&
    !applicationName.includes("/") &&
    !applicationName.includes("\\") &&
    !/[\x00-\x1F\x7F]/.test(applicationName)
  );
}

/**
 * Internal helper executing locked application section CRUD mutations on `config-manifest.json`.
 */
export class ManifestMutations {
  public static setApplication(
    manifestPath: string,
    applicationName: string,
    configurationDirectory?: string,
    lockTimeoutMs?: number,
    manifestLockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!isValidApplicationName(applicationName)) {
      return fail(
        "manifest: application name must be non-blank and must not contain path separators or control characters",
        "Validation"
      );
    }
    if (lockTimeoutMs !== undefined && (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0)) {
      return fail(`manifest: lockTimeoutMs '${lockTimeoutMs}' must be greater than zero`, "Validation");
    }
    if (!Number.isFinite(manifestLockTimeoutMs) || manifestLockTimeoutMs <= 0) {
      return fail(`manifest: manifestLockTimeoutMs '${manifestLockTimeoutMs}' must be greater than zero`, "Validation");
    }
    if (
      configurationDirectory !== undefined &&
      (configurationDirectory.trim().length === 0 || /[\x00-\x1F\x7F]/.test(configurationDirectory))
    ) {
      return fail("manifest: configurationDirectory must be non-blank and free of control characters", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    const parentDir = path.dirname(fullPath);
    const dirRes = ProtectedFileSystem.createDirectory(parentDir);
    if (!dirRes.ok) return dirRes;
    const safeRes = DirectorySafety.verify(parentDir);
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(manifestLockTimeoutMs), () => {
      let manifest: ConfigurationManifest = {
        version: ConfigurationManifestReader.SUPPORTED_VERSION,
        applications: {}
      };
      if (fs.existsSync(fullPath)) {
        const existing = ConfigurationManifestReader.readManifest(fullPath);
        if (!existing.ok) return existing;
        manifest = existing.value;
      }

      const apps: Record<string, ApplicationManifestEntry> = { ...(manifest.applications ?? {}) };
      const previous = apps[applicationName];
      const effectiveDir =
        configurationDirectory !== undefined
          ? configurationDirectory
          : previous?.configurationDirectory && previous.configurationDirectory.trim().length > 0
            ? previous.configurationDirectory
            : applicationName;

      const physicalDir = ConfigurationManifestReader.resolveDirectory(fullPath, effectiveDir);
      const appDirRes = ProtectedFileSystem.createDirectory(physicalDir);
      if (!appDirRes.ok) return appDirRes;
      const appSafeRes = DirectorySafety.verify(physicalDir);
      if (!appSafeRes.ok) return appSafeRes;

      const resolvedLockTimeoutMs =
        lockTimeoutMs !== undefined ? Math.round(lockTimeoutMs) : previous?.lockTimeoutMs;
      const resolvedLegacyTimeout = lockTimeoutMs !== undefined ? undefined : previous?.lockTimeout;
      apps[applicationName] = {
        configurationDirectory: effectiveDir,
        ...(resolvedLockTimeoutMs !== undefined ? { lockTimeoutMs: resolvedLockTimeoutMs } : {}),
        ...(resolvedLegacyTimeout !== undefined ? { lockTimeout: resolvedLegacyTimeout } : {}),
        ...(previous?.sharedNamespaces !== undefined && previous.sharedNamespaces.length > 0
          ? { sharedNamespaces: [...previous.sharedNamespaces] }
          : {}),
        ...(typeof previous?.useBroker === "boolean" ? { useBroker: previous.useBroker } : {})
      };

      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({ ...manifest, applications: apps })
      );
      if (writeRes.ok) {
        mutationsLogger.debug("Set application {applicationName}", { applicationName }, "manifest.setApplication");
      }
      return writeRes;
    });
  }

  public static removeApplication(
    manifestPath: string,
    applicationName: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!applicationName || applicationName.trim().length === 0) {
      return fail("manifest: application name must not be blank", "Validation");
    }
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0) {
      return fail("manifest: lockTimeoutMs must be a positive integer", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
    const safeRes = DirectorySafety.verify(path.dirname(fullPath));
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(lockTimeoutMs), () => {
      if (!fs.existsSync(fullPath)) return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const apps: Record<string, ApplicationManifestEntry> = { ...(manifest.applications ?? {}) };
      if (!Object.prototype.hasOwnProperty.call(apps, applicationName)) {
        return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");
      }
      delete apps[applicationName];

      const activeShared = new Set<string>(Object.values(apps).flatMap((section) => section.sharedNamespaces ?? []));
      const updatedRegistry: Record<string, string> = {};
      for (const [ns, relPath] of Object.entries(manifest.namespaceRegistry ?? {})) {
        if (activeShared.has(ns)) updatedRegistry[ns] = relPath;
      }

      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({
          ...manifest,
          namespaceRegistry: updatedRegistry,
          applications: apps
        })
      );
      if (writeRes.ok) {
        mutationsLogger.debug("Removed application {applicationName}", { applicationName }, "manifest.removeApplication");
      }
      return writeRes;
    });
  }
}
