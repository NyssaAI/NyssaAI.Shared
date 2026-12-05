// Responsibility: Execute cross-process locked mutations on manifest global broker policy and per-application broker overrides.
// Public interface:
// `-- ManifestBrokerWriter
//     +-- setApplicationBrokerOverride(manifestPath, applicationName, useBroker, lockTimeoutMs)
//     `-- setBrokerPolicy(manifestPath, isEnabled, endpoint, lockTimeoutMs)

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

const brokerWriterLogger = getLogger("nyssa_ai_configuration.manifest_admin");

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
 * Internal helper managing root `broker` policy and `applications.<app>.useBroker` under manifest lock.
 */
export class ManifestBrokerWriter {
  /** Updates global broker enablement and endpoint, omitting `broker` on disk when disabled with null endpoint. */
  public static setBrokerPolicy(
    manifestPath: string,
    isEnabled: boolean,
    endpoint?: string | null,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
  ): Result<void> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    if (
      endpoint !== undefined &&
      endpoint !== null &&
      (typeof endpoint !== "string" || endpoint.trim().length === 0 || /[\x00-\x1F\x7F]/.test(endpoint))
    ) {
      return fail("manifest: broker endpoint must be non-blank and must not contain control characters", "Validation");
    }
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0) {
      return fail("manifest: lockTimeout must be greater than zero", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    const parentDir = path.dirname(fullPath);
    const dirRes = ProtectedFileSystem.createDirectory(parentDir);
    if (!dirRes.ok) return dirRes;
    const safeRes = DirectorySafety.verify(parentDir);
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(lockTimeoutMs), () => {
      let manifest: ConfigurationManifest = {
        version: ConfigurationManifestReader.SUPPORTED_VERSION,
        applications: {}
      };
      if (fs.existsSync(fullPath)) {
        const existing = ConfigurationManifestReader.readManifest(fullPath);
        if (!existing.ok) return existing;
        manifest = existing.value;
      }

      const nextBroker =
        !isEnabled && (endpoint === undefined || endpoint === null)
          ? undefined
          : {
              isEnabled,
              ...(endpoint !== undefined && endpoint !== null ? { endpoint } : {})
            };

      const updated: ConfigurationManifest = {
        version: manifest.version || ConfigurationManifestReader.SUPPORTED_VERSION,
        ...(manifest.keyVaults !== undefined ? { keyVaults: manifest.keyVaults } : {}),
        ...(manifest.namespaceRegistry !== undefined ? { namespaceRegistry: manifest.namespaceRegistry } : {}),
        applications: manifest.applications ?? {},
        ...(nextBroker !== undefined ? { broker: nextBroker } : {})
      };

      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk(updated)
      );
      if (writeRes.ok) {
        brokerWriterLogger.debug("Updated manifest broker policy (enabled={isEnabled})", { isEnabled }, "manifest.setBrokerPolicy");
      }
      return writeRes;
    });
  }

  /** Sets or clears `applications.<app>.useBroker` under exclusive manifest lock. */
  public static setApplicationBrokerOverride(
    manifestPath: string,
    applicationName: string,
    useBroker: boolean | null,
    lockTimeoutMs: number = ConfigurationManifestWriter.DEFAULT_LOCK_TIMEOUT_MS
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
    if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs <= 0) {
      return fail("manifest: lockTimeout must be greater than zero", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) {
      return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
    }

    const safeRes = DirectorySafety.verify(path.dirname(fullPath));
    if (!safeRes.ok) return safeRes;

    return ManifestFileLock.withLockSync(fullPath, Math.round(lockTimeoutMs), () => {
      if (!fs.existsSync(fullPath)) {
        return fail(`manifest: no manifest at '${fullPath}'`, "NotFound");
      }

      const existing = ConfigurationManifestReader.readManifest(fullPath);
      if (!existing.ok) return existing;

      const manifest = existing.value;
      const apps: Record<string, ApplicationManifestEntry> = { ...(manifest.applications ?? {}) };
      const section = apps[applicationName];
      if (!section) {
        return fail(`manifest: '${fullPath}' has no section for '${applicationName}'`, "NotFound");
      }

      const { useBroker: _prevOverride, ...restSection } = section;
      void _prevOverride;
      apps[applicationName] = {
        ...restSection,
        ...(useBroker !== null ? { useBroker } : {})
      };

      const writeRes = ManifestFileLock.writeJsonAtomically(
        fullPath,
        manifestPath,
        ConfigurationManifestWriter.prepareForDisk({
          ...manifest,
          applications: apps
        })
      );
      if (writeRes.ok) {
        brokerWriterLogger.debug(
          "Updated application broker override for {applicationName}",
          { applicationName },
          "manifest.setApplicationBrokerOverride"
        );
      }
      return writeRes;
    });
  }
}
