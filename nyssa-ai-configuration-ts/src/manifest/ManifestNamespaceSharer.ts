// Responsibility: Execute cross-process locked shared-namespace registration, attachment, promotion, and detaching on config-manifest.json.
// Public interface:
// `-- ManifestNamespaceSharer
//     +-- attachSharedNamespace(manifestPath, applicationName, namespace, lockTimeoutMs)
//     +-- registerSharedNamespace(manifestPath, namespace, filePath, lockTimeoutMs)
//     +-- shareNamespace(manifestPath, namespace, applicationName, sourceApplicationName, lockTimeoutMs)
//     `-- unshareNamespace(manifestPath, namespace, applicationName, lockTimeoutMs)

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
import { ManifestFileLock } from "./ManifestFileLock.js";
import { ManifestNamespaceRegistry } from "./ManifestNamespaceRegistry.js";

const sharerLogger = getLogger("nyssa_ai_configuration.manifest_admin");

function withAttachedNamespace(section: ApplicationManifestEntry, namespace: string): ApplicationManifestEntry {
  const current = section.sharedNamespaces ?? [];
  return current.includes(namespace) ? section : { ...section, sharedNamespaces: [...current, namespace] };
}

function moveToPrivateFile(sourceFile: string, destinationFile: string): Result<void> {
  try {
    try {
      fs.renameSync(sourceFile, destinationFile);
    } catch (renameErr: unknown) {
      if ((renameErr as { code?: string }).code !== "EXDEV") throw renameErr;
      const createRes = ProtectedFileSystem.createFile(destinationFile, fs.readFileSync(sourceFile, "utf8"));
      if (!createRes.ok) return createRes;
      fs.unlinkSync(sourceFile);
      return ok(undefined);
    }
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(destinationFile, 0o600);
      } catch {
        // best-effort chmod on POSIX
      }
    }
    return ok(undefined);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(`manifest: moving '${sourceFile}' to '${destinationFile}' failed: ${message}`, "Forbidden");
  }
}

/**
 * Internal helper managing `namespaceRegistry` and `applications.<app>.sharedNamespaces` under exclusive manifest lock.
 */
export class ManifestNamespaceSharer {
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
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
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

    return ManifestFileLock.withLockSync(fullPath, Math.round(timeoutMs), () => {
      let manifest: ConfigurationManifest = { version: ConfigurationManifestReader.SUPPORTED_VERSION, applications: {} };
      if (fs.existsSync(fullPath)) {
        const existing = ConfigurationManifestReader.readManifest(fullPath);
        if (!existing.ok) return existing;
        manifest = existing.value;
      }

      const updatedRegistry: Record<string, string> = { ...(manifest.namespaceRegistry ?? {}), [namespace]: filePath };
      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({ ...manifest, namespaceRegistry: updatedRegistry })
      );
      if (writeRes.ok) {
        sharerLogger.debug("Registered shared namespace {namespace}", { namespace }, "manifest.registerSharedNamespace");
      }
      return writeRes;
    });
  }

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
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return fail("manifest: lockTimeoutMs must be a positive integer", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");

    const safeRes = DirectorySafety.verify(path.dirname(fullPath));
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(timeoutMs), () => {
      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const registry = manifest.namespaceRegistry ?? {};
      if (!Object.prototype.hasOwnProperty.call(registry, namespace)) {
        return fail(`manifest: '${namespace}' missing from namespaceRegistry`, "NotFound");
      }

      const apps = manifest.applications ?? {};
      const section = apps[applicationName];
      if (!section) return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");

      if ((section.sharedNamespaces ?? []).includes(namespace)) return ok(undefined);

      const updatedApps: Record<string, ApplicationManifestEntry> = {
        ...apps,
        [applicationName]: withAttachedNamespace(section, namespace)
      };
      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({ ...manifest, applications: updatedApps })
      );
      if (writeRes.ok) {
        sharerLogger.debug("Attached shared namespace {namespace} to {applicationName}", { namespace, applicationName }, "manifest.attachSharedNamespace");
      }
      return writeRes;
    });
  }

  public static shareNamespace(
    manifestPath: string,
    namespace: string,
    applicationName: string,
    sourceApplicationName?: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!ManifestNamespaceRegistry.isValidNamespaceName(namespace)) {
      return fail(`manifest: '${namespace}' is not a valid namespace identifier`, "Validation");
    }
    if (!applicationName || applicationName.trim().length === 0) {
      return fail("manifest: application name must not be blank", "Validation");
    }
    if (sourceApplicationName !== undefined && sourceApplicationName.trim().length === 0) {
      return fail("manifest: sourceApplicationName must not be blank", "Validation");
    }
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0) {
      return fail("manifest: lockTimeoutMs must be a positive integer", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
    const safeRes = DirectorySafety.verify(path.dirname(fullPath));
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(lockTimeoutMs), () => {
      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const apps: Record<string, ApplicationManifestEntry> = { ...(manifest.applications ?? {}) };
      if (!Object.prototype.hasOwnProperty.call(apps, applicationName)) {
        return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");
      }
      if (sourceApplicationName !== undefined && !Object.prototype.hasOwnProperty.call(apps, sourceApplicationName)) {
        return fail(`manifest: '${fullPath}' has no section for '${sourceApplicationName}'`, "NotFound");
      }

      const updatedRegistry: Record<string, string> = { ...(manifest.namespaceRegistry ?? {}) };
      let registeredPath = updatedRegistry[namespace];
      if (registeredPath === undefined) {
        registeredPath = `shared/${namespace}.json`;
        updatedRegistry[namespace] = registeredPath;
      }

      const resolvedSharedPath = ManifestNamespaceRegistry.resolvePath(fullPath, registeredPath);
      const sharedParentDir = path.dirname(resolvedSharedPath);
      const sharedDirRes = ProtectedFileSystem.createDirectory(sharedParentDir);
      if (!sharedDirRes.ok) return sharedDirRes;
      const sharedSafeRes = DirectorySafety.verify(sharedParentDir);
      if (!sharedSafeRes.ok) return sharedSafeRes;

      if (sourceApplicationName !== undefined) {
        const sourceSection = apps[sourceApplicationName]!;
        if (sourceSection.configurationDirectory && sourceSection.configurationDirectory.trim().length > 0) {
          const sourceDir = ConfigurationManifestReader.resolveDirectory(fullPath, sourceSection.configurationDirectory);
          const sourceFile = path.join(sourceDir, `${namespace}.json`);
          if (fs.existsSync(sourceFile) && fs.statSync(sourceFile).isFile() && !fs.existsSync(resolvedSharedPath)) {
            const moveRes = moveToPrivateFile(sourceFile, resolvedSharedPath);
            if (!moveRes.ok) return moveRes;
          }
        }
        apps[sourceApplicationName] = withAttachedNamespace(apps[sourceApplicationName]!, namespace);
      }
      apps[applicationName] = withAttachedNamespace(apps[applicationName]!, namespace);

      return ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({ ...manifest, namespaceRegistry: updatedRegistry, applications: apps })
      );
    });
  }

  public static unshareNamespace(
    manifestPath: string,
    namespace: string,
    applicationName: string,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (!ManifestNamespaceRegistry.isValidNamespaceName(namespace)) {
      return fail(`manifest: '${namespace}' is not a valid namespace identifier`, "Validation");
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
      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const apps: Record<string, ApplicationManifestEntry> = { ...(manifest.applications ?? {}) };
      const section = apps[applicationName];
      if (!section) return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");

      const remaining = (section.sharedNamespaces ?? []).filter((ns) => ns !== namespace);
      const { sharedNamespaces: _prevShared, ...restSection } = section;
      void _prevShared;
      apps[applicationName] = { ...restSection, ...(remaining.length > 0 ? { sharedNamespaces: remaining } : {}) };

      const updatedRegistry: Record<string, string> = { ...(manifest.namespaceRegistry ?? {}) };
      const stillReferenced = Object.values(apps).some((app) => (app.sharedNamespaces ?? []).includes(namespace));
      if (!stillReferenced) delete updatedRegistry[namespace];

      return ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({ ...manifest, namespaceRegistry: updatedRegistry, applications: apps })
      );
    });
  }
}
