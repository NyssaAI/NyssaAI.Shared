// Responsibility: Read and validate root keyVaults and application sections from the configuration manifest.
// Public interface:
// `-- ConfigurationManifestReader
//     +-- DEFAULT_LOCK_TIMEOUT_MS
//     +-- DEFAULT_MANIFEST_FILENAME
//     +-- DEFAULT_MANIFEST_FOLDER
//     +-- SUPPORTED_VERSION
//     +-- defaultManifestPath(homeDirectory)
//     +-- readApplication(manifestPath, applicationName, bypassBroker)
//     +-- readManifest(manifestPath)
//     +-- resolveDirectory(manifestPath, configurationDirectory)
//     `-- resolveEffectiveManifestPath(options)

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { DirectorySafety } from "../fileSecurity/DirectorySafety.js";
import { TimeSpanParser } from "./TimeSpanParser.js";
import { ManifestVaultValidator } from "./ManifestVaultValidator.js";
import { ManifestNamespaceRegistry } from "./ManifestNamespaceRegistry.js";
import { ManifestJsonParser } from "./ManifestJsonParser.js";
import type { ConfigurationManifest } from "./ConfigurationManifest.js";
import type { ApplicationManifestEntry } from "./ApplicationManifestEntry.js";
import type { VaultManifestEntry } from "./VaultManifestEntry.js";
import type { ResolvedApplicationSettings } from "./ResolvedApplicationSettings.js";

/**
 * ConfigurationManifestReader locates and parses configuration manifest files.
 */
export class ConfigurationManifestReader {
  public static readonly DEFAULT_MANIFEST_FILENAME = "config-manifest.json";
  public static readonly DEFAULT_MANIFEST_FOLDER = ".nyssa-ai";
  public static readonly DEFAULT_LOCK_TIMEOUT_MS = 10000;
  public static readonly SUPPORTED_VERSION = 1;

  /**
   * Resolves the effective manifest path honoring explicit pin, local application manifest discovery, and user master fallback.
   */
  public static resolveEffectiveManifestPath(options?: {
    readonly configManifest?: string | undefined;
    readonly allowLocalManifestDiscovery?: boolean | undefined;
    readonly runtimeRoot?: string | undefined;
  }): { readonly manifestPath: string; readonly isLocalManifest: boolean } {
    if (options?.configManifest && options.configManifest.trim().length > 0) {
      return {
        manifestPath: path.resolve(options.configManifest),
        isLocalManifest: false
      };
    }

    if (options?.allowLocalManifestDiscovery !== false) {
      const root =
        options?.runtimeRoot && options.runtimeRoot.trim().length > 0
          ? path.resolve(options.runtimeRoot)
          : process.argv[1] && process.argv[1].trim().length > 0
            ? path.dirname(path.resolve(process.argv[1]))
            : path.dirname(process.execPath);
      const localCandidate = path.resolve(this.defaultManifestPath(root));
      if (fs.existsSync(localCandidate)) {
        return {
          manifestPath: localCandidate,
          isLocalManifest: true
        };
      }
    }

    return {
      manifestPath: path.resolve(this.defaultManifestPath()),
      isLocalManifest: false
    };
  }

  /**
   * Returns the user's default manifest path (<home>/.nyssa-ai/config-manifest.json).
   */
  public static defaultManifestPath(homeDirectory?: string): string {
    const home = homeDirectory || os.homedir();
    return path.join(home, this.DEFAULT_MANIFEST_FOLDER, this.DEFAULT_MANIFEST_FILENAME);
  }

  /**
   * Resolves a configuration directory: relative paths resolve relative to the manifest directory.
   */
  public static resolveDirectory(manifestPath: string, configurationDirectory: string): string {
    if (path.isAbsolute(configurationDirectory)) {
      return path.resolve(configurationDirectory);
    }
    return path.resolve(path.dirname(manifestPath), configurationDirectory);
  }

  /**
   * Reads and parses a ConfigurationManifest file, enforcing private-file permissions and schema rules.
   */
  public static readManifest(manifestPath: string): Result<ConfigurationManifest> {
    const resolved = path.resolve(manifestPath);
    if (!fs.existsSync(resolved)) {
      return fail(`manifest: no manifest at '${manifestPath}'`, "NotFound");
    }

    const fileSafe = DirectorySafety.verifyFile(manifestPath);
    if (!fileSafe.ok) {
      return fileSafe;
    }

    let raw: string;
    try {
      raw = fs.readFileSync(resolved, "utf8");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(`manifest: reading '${manifestPath}' failed: ${message}`, "Forbidden");
    }

    const parseRes = ManifestJsonParser.parseJsonc(manifestPath, raw);
    if (!parseRes.ok) {
      return parseRes;
    }

    const root = parseRes.value;
    if (ManifestVaultValidator.hasAnySecrets(root)) {
      const privateSafe = DirectorySafety.verifyPrivateFile(manifestPath);
      if (!privateSafe.ok) {
        return privateSafe;
      }
    }

    if (root["version"] !== this.SUPPORTED_VERSION) {
      return fail(
        `manifest: '${manifestPath}' is not a version ${this.SUPPORTED_VERSION} manifest`,
        "Validation"
      );
    }

    const brokerRes = ManifestJsonParser.parseBroker(manifestPath, root["broker"]);
    if (!brokerRes.ok) {
      return brokerRes;
    }

    const rawApps = root["applications"];
    if (rawApps !== undefined && rawApps !== null && (typeof rawApps !== "object" || Array.isArray(rawApps))) {
      return fail(
        `manifest: '${manifestPath}' failed validation: 'applications' must be an object`,
        "Validation"
      );
    }

    const rawKeyVaults = root["keyVaults"];
    if (
      rawKeyVaults !== undefined &&
      rawKeyVaults !== null &&
      (typeof rawKeyVaults !== "object" || Array.isArray(rawKeyVaults))
    ) {
      return fail(
        `manifest: '${manifestPath}' failed validation: 'keyVaults' must be an object`,
        "Validation"
      );
    }

    const namespaceRegistryRes = ManifestNamespaceRegistry.parse(manifestPath, root["namespaceRegistry"]);
    if (!namespaceRegistryRes.ok) return namespaceRegistryRes;
    const normalizedNamespaceRegistry = namespaceRegistryRes.value;

    const normalizedApps: Record<string, ApplicationManifestEntry> = {};
    for (const [appName, rawSection] of Object.entries((rawApps as Record<string, unknown> | undefined) ?? {})) {
      if (!rawSection || typeof rawSection !== "object" || Array.isArray(rawSection)) {
        return fail(
          `manifest: applications.${appName} in '${manifestPath}' must be an object`,
          "Validation"
        );
      }
      const sectionObj = rawSection as Record<string, unknown>;
      if (sectionObj["keyVault"] !== undefined && sectionObj["keyVault"] !== null) {
        return fail(
          `manifest: applications.${appName}.keyVault is no longer supported; move vault definitions to root 'keyVaults'`,
          "Validation"
        );
      }
      if (
        sectionObj["useBroker"] !== undefined &&
        sectionObj["useBroker"] !== null &&
        typeof sectionObj["useBroker"] !== "boolean"
      ) {
        return fail(
          `manifest: applications.${appName}.useBroker in '${manifestPath}' must be a boolean`,
          "Validation"
        );
      }
      const namespaceFilesRes = ManifestNamespaceRegistry.resolveApplicationFiles(
        manifestPath,
        appName,
        sectionObj["sharedNamespaces"],
        normalizedNamespaceRegistry
      );
      if (!namespaceFilesRes.ok) return namespaceFilesRes;
      const { keyVault: _ignored, useBroker: rawUseBroker, ...rest } = sectionObj;
      void _ignored;
      normalizedApps[appName] = {
        ...(rest as ApplicationManifestEntry),
        ...(typeof rawUseBroker === "boolean" ? { useBroker: rawUseBroker } : {})
      };
    }

    const normalizedVaults: Record<string, VaultManifestEntry> = {};
    for (const [vaultName, rawVault] of Object.entries((rawKeyVaults as Record<string, unknown> | undefined) ?? {})) {
      const entryRes = ManifestVaultValidator.validateManifestEntry(vaultName, rawVault);
      if (!entryRes.ok) {
        return entryRes;
      }
      normalizedVaults[vaultName] = entryRes.value;
    }

    return ok({
      version: this.SUPPORTED_VERSION,
      ...(brokerRes.value !== undefined ? { broker: brokerRes.value } : {}),
      keyVaults: normalizedVaults,
      namespaceRegistry: normalizedNamespaceRegistry,
      applications: normalizedApps
    });
  }

  /**
   * Reads the configuration section for one application, returning its settled settings, broker policy, and root keyVaults.
   */
  public static readApplication(
    manifestPath: string,
    applicationName: string,
    bypassBroker: boolean = false
  ): Result<ResolvedApplicationSettings> {
    const manifestResult = this.readManifest(manifestPath);
    if (!manifestResult.ok) {
      return manifestResult;
    }

    const manifest = manifestResult.value;
    const section = manifest.applications?.[applicationName];
    if (!section) {
      return fail(
        `manifest: '${manifestPath}' has no section for '${applicationName}'; run the application's init command, or add applications.${applicationName}.configurationDirectory`,
        "NotFound"
      );
    }

    const effectiveUseBroker = !bypassBroker && (section.useBroker ?? manifest.broker?.isEnabled ?? false);
    if (!effectiveUseBroker && (!section.configurationDirectory || section.configurationDirectory.trim().length === 0)) {
      return fail(
        `manifest: the section for '${applicationName}' in '${manifestPath}' names no configurationDirectory`,
        "NotFound"
      );
    }

    const resolvedDirectory =
      section.configurationDirectory && section.configurationDirectory.trim().length > 0
        ? this.resolveDirectory(manifestPath, section.configurationDirectory)
        : "";

    const namespaceFilesRes = ManifestNamespaceRegistry.resolveApplicationFiles(
      manifestPath,
      applicationName,
      section.sharedNamespaces,
      manifest.namespaceRegistry ?? {}
    );
    if (!namespaceFilesRes.ok) return namespaceFilesRes;

    let lockTimeoutMs = this.DEFAULT_LOCK_TIMEOUT_MS;
    if (section.lockTimeoutMs !== undefined && section.lockTimeoutMs !== null) {
      if (typeof section.lockTimeoutMs !== "number" || section.lockTimeoutMs <= 0) {
        return fail(
          `manifest: '${manifestPath}' names lockTimeoutMs '${section.lockTimeoutMs}' for '${applicationName}', which is not a positive integer`,
          "Validation"
        );
      }
      lockTimeoutMs = Math.round(section.lockTimeoutMs);
    } else if (section.lockTimeout !== undefined && section.lockTimeout !== null) {
      if (typeof section.lockTimeout === "number" && section.lockTimeout > 0) {
        lockTimeoutMs = Math.round(section.lockTimeout);
      } else if (typeof section.lockTimeout === "string") {
        const parseRes = TimeSpanParser.parse(section.lockTimeout);
        if (!parseRes.ok) {
          return fail(
            `manifest: '${manifestPath}' names lockTimeout '${section.lockTimeout}' for '${applicationName}', which is not a positive TimeSpan`,
            "Validation"
          );
        }
        lockTimeoutMs = parseRes.value;
      } else {
        return fail(
          `manifest: '${manifestPath}' names invalid lockTimeout for '${applicationName}'`,
          "Validation"
        );
      }
    }

    return ok({
      configurationDirectory: resolvedDirectory,
      lockTimeoutMs,
      keyVaults: manifest.keyVaults ?? {},
      namespaceFiles: namespaceFilesRes.value,
      effectiveUseBroker,
      ...(manifest.broker?.endpoint != null ? { brokerEndpoint: manifest.broker.endpoint } : {})
    });
  }
}
