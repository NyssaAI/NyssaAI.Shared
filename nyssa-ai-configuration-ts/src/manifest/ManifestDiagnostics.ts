// Responsibility: Inspect manifest health diagnostics and execute unsealed external vault administrative operations without exposing secrets.
// Public interface:
// `-- ManifestDiagnostics
//     +-- checkHealth(manifestPath)
//     +-- deleteVaultSecret(manifestPath, vaultName, secretId, options)
//     +-- renameVaultSecret(manifestPath, vaultName, secretId, newKey, options)
//     `-- scanVault(manifestPath, vaultName, options)

import * as fs from "node:fs";
import * as path from "node:path";
import { getLogger } from "@nyssa-ai/logging";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationBootstrap } from "../ConfigurationBootstrap.js";
import { DirectorySafety } from "../fileSecurity/DirectorySafety.js";
import type { ConfigurationRemoval } from "../values/ConfigurationRemoval.js";
import { VaultProviderFactoryBitwarden } from "../vault/bitwarden/VaultProviderFactoryBitwarden.js";
import type { IVaultProvider } from "../vault/IVaultProvider.js";
import type { IVaultProviderFactory } from "../vault/IVaultProviderFactory.js";
import type { VaultSecretMetadata } from "../vault/VaultSecretMetadata.js";
import { ConfigurationManifestReader } from "./ConfigurationManifestReader.js";
import type { ManifestHealthReport } from "./ManifestHealthReport.js";
import { ManifestVaultUnsealer } from "./ManifestVaultUnsealer.js";
import { ManifestVaultValidator } from "./ManifestVaultValidator.js";
import type { ScanVaultOptions } from "./ScanVaultOptions.js";
import type { VaultOptions } from "./VaultOptions.js";

const diagnosticsLogger = getLogger("nyssa_ai_configuration.manifest_admin");

function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Internal helper evaluating manifest health reports and scanning configured vault metadata.
 */
export class ManifestDiagnostics {
  public static checkHealth(manifestPath: string): Result<ManifestHealthReport> {
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }

    const fullPath = path.resolve(manifestPath);
    if (!fs.existsSync(fullPath)) {
      return ok({
        manifestPath: fullPath,
        exists: false,
        isPrivateFile: false,
        applicationCount: 0,
        vaultCount: 0,
        sharedNamespaceCount: 0,
        issues: []
      });
    }

    const issues: string[] = [];
    const seen = new Set<string>();
    const recordIssue = (msg: string): void => {
      if (msg.length > 0 && !seen.has(msg)) {
        seen.add(msg);
        issues.push(msg);
      }
    };

    const privateFile = DirectorySafety.verifyPrivateFile(fullPath);
    const isPrivate = privateFile.ok;
    if (!privateFile.ok) {
      recordIssue(privateFile.message);
    }

    const parentDir = path.dirname(fullPath);
    if (parentDir.trim().length > 0) {
      const parentSafe = DirectorySafety.verify(parentDir);
      if (!parentSafe.ok) {
        recordIssue(parentSafe.message);
      }
    }

    const readRes = ConfigurationManifestReader.readManifest(fullPath);
    if (!readRes.ok) {
      recordIssue(readRes.message);
      return ok({
        manifestPath: fullPath,
        exists: true,
        isPrivateFile: isPrivate,
        applicationCount: 0,
        vaultCount: 0,
        sharedNamespaceCount: 0,
        issues
      });
    }

    const manifest = readRes.value;
    const globalBrokerEnabled = manifest.broker?.isEnabled ?? false;
    for (const [appName, section] of Object.entries(manifest.applications ?? {})) {
      const effectiveUseBroker = section.useBroker ?? globalBrokerEnabled;
      if (!section.configurationDirectory || section.configurationDirectory.trim().length === 0) {
        if (!effectiveUseBroker) {
          recordIssue(`manifest: the section for '${appName}' in '${fullPath}' names no configurationDirectory`);
        }
        continue;
      }
      const resolvedDir = ConfigurationManifestReader.resolveDirectory(fullPath, section.configurationDirectory);
      const dirSafe = DirectorySafety.verify(resolvedDir);
      if (!dirSafe.ok) {
        recordIssue(dirSafe.message);
      }
    }

    return ok({
      manifestPath: fullPath,
      exists: true,
      isPrivateFile: isPrivate,
      applicationCount: Object.keys(manifest.applications ?? {}).length,
      vaultCount: Object.keys(manifest.keyVaults ?? {}).length,
      sharedNamespaceCount: Object.keys(manifest.namespaceRegistry ?? {}).length,
      issues
    });
  }

  public static async scanVault(
    manifestPath: string,
    vaultName: string,
    options?: ScanVaultOptions
  ): Promise<Result<readonly VaultSecretMetadata[]>> {
    return ManifestDiagnostics.executeOnVault(
      manifestPath,
      vaultName,
      "manifest.scanVault",
      async (provider, signal) => {
        if (!provider.listSecrets) {
          return fail(`vault: provider '${vaultName}' does not support listing secrets.`, "Validation");
        }
        const listRes = await provider.listSecrets(signal);
        if (!listRes.ok) return listRes;

        const sanitized: VaultSecretMetadata[] = listRes.value
          .map((item) => ({
            id: item.id,
            key: item.key,
            ...(item.projectId !== undefined ? { projectId: item.projectId } : {})
          }))
          .sort((a, b) => {
            const cmp = compareOrdinal(a.key, b.key);
            return cmp !== 0 ? cmp : compareOrdinal(a.id, b.id);
          });

        diagnosticsLogger.debug(
          "Scanned vault {vaultName} metadata ({count} entries)",
          { vaultName, count: sanitized.length },
          "manifest.scanVault"
        );
        return ok(sanitized);
      },
      options
    );
  }

  public static async renameVaultSecret(
    manifestPath: string,
    vaultName: string,
    secretId: string,
    newKey: string,
    options?: ScanVaultOptions
  ): Promise<Result<void>> {
    return ManifestDiagnostics.executeOnVault(
      manifestPath,
      vaultName,
      "manifest.renameVaultSecret",
      async (provider, signal) => {
        if (!provider.renameSecret) {
          return fail(`vault: provider '${vaultName}' does not support renaming secrets by ID.`, "Validation");
        }
        return provider.renameSecret(secretId, newKey, signal);
      },
      options
    );
  }

  public static async deleteVaultSecret(
    manifestPath: string,
    vaultName: string,
    secretId: string,
    options?: ScanVaultOptions
  ): Promise<Result<ConfigurationRemoval>> {
    return ManifestDiagnostics.executeOnVault(
      manifestPath,
      vaultName,
      "manifest.deleteVaultSecret",
      async (provider, signal) => {
        if (!provider.deleteSecretById) {
          return fail(`vault: provider '${vaultName}' does not support deleting secrets by ID.`, "Validation");
        }
        return provider.deleteSecretById(secretId, signal);
      },
      options
    );
  }

  private static async executeOnVault<T>(
    manifestPath: string,
    vaultName: string,
    operationName: string,
    action: (provider: IVaultProvider, signal?: AbortSignal) => Promise<Result<T>>,
    options?: ScanVaultOptions
  ): Promise<Result<T>> {
    options?.signal?.throwIfAborted();
    if (!manifestPath || manifestPath.trim().length === 0) {
      return fail("manifest: manifestPath must not be blank", "Validation");
    }
    const validName = ManifestVaultValidator.validateVaultName(vaultName);
    if (!validName.ok) return validName;

    const fullPath = path.resolve(manifestPath);
    const readRes = ConfigurationManifestReader.readManifest(fullPath);
    if (!readRes.ok) return readRes;

    const vaultEntry = readRes.value.keyVaults?.[vaultName];
    if (!vaultEntry) {
      return fail(`manifest: '${fullPath}' has no keyVaults entry named '${vaultName}'`, "NotFound");
    }

    const effectiveRes = await ManifestVaultUnsealer.resolveEffectiveVaults(
      new Map<string, VaultOptions>(),
      { [vaultName]: vaultEntry },
      () =>
        options?.manifestKeyring ??
        options?.keyring ??
        ConfigurationBootstrap.resolveManifestKeyring(fullPath)
    );
    if (!effectiveRes.ok) return effectiveRes;

    const unsealedVault = effectiveRes.value.get(vaultName);
    if (!unsealedVault) {
      return fail(`manifest: '${fullPath}' has no keyVaults entry named '${vaultName}'`, "NotFound");
    }

    const mutableSecrets: Record<string, string> = { ...(unsealedVault.secrets ?? {}) };
    try {
      const factories = options?.vaultFactories ?? [];
      let matchingFactory: IVaultProviderFactory | undefined = factories.find((f) => f.kind === unsealedVault.kind);
      if (
        !matchingFactory &&
        (unsealedVault.kind === VaultProviderFactoryBitwarden.DEFAULT_KIND ||
          unsealedVault.kind === VaultProviderFactoryBitwarden.SHORT_KIND ||
          unsealedVault.kind === VaultProviderFactoryBitwarden.LEGACY_KIND)
      ) {
        matchingFactory = new VaultProviderFactoryBitwarden(unsealedVault.kind, options?.commandRunner);
      }
      if (!matchingFactory) {
        return fail(
          `manifest: vault '${vaultName}' is of kind '${unsealedVault.kind}', but no IVaultProviderFactory of that kind is registered`,
          "Validation"
        );
      }

      const normalizedVault: VaultOptions = {
        ...unsealedVault,
        settings: unsealedVault.settings ?? {},
        secrets: mutableSecrets
      };
      const defaultGetCredential = async (): Promise<Result<string>> =>
        fail(
          `configuration: authorization required for provider '${vaultName}'; no credential resolver was supplied for ${operationName}`,
          "Forbidden"
        );
      const providerRes = matchingFactory.create(normalizedVault, options?.getCredential ?? defaultGetCredential);
      if (!providerRes.ok) return providerRes;

      return await action(providerRes.value, options?.signal);
    } finally {
      for (const secretKey of Object.keys(mutableSecrets)) {
        mutableSecrets[secretKey] = "";
        delete mutableSecrets[secretKey];
      }
    }
  }
}
