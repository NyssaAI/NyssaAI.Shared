// Responsibility: Use-case test manifest-admin lifecycle, path-free namespace sharing, vault scanning, health checks, and cache eviction.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ok, type Result } from "@nyssa-ai/result";
import {
  ConfigurationClient,
  ConfigurationManifestAdmin,
  ConfigurationManifestWriter,
  InMemoryKeyring
} from "../../src/index.js";
import type { IVaultProvider } from "../../src/vault/IVaultProvider.js";
import type { IVaultProviderFactory } from "../../src/vault/IVaultProviderFactory.js";
import type { VaultOptions } from "../../src/manifest/VaultOptions.js";

describe("ManifestAdmin Public Use-Case Workflow", () => {
  let tempDir: string;
  let manifestPath: string;
  let appDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-manifest-admin-uc-"));
    manifestPath = path.join(tempDir, ".nyssa-ai", "admin-manifest.json");
    appDir = path.join(tempDir, ".nyssa-ai", "orders");
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("manifestAdmin_registersAttachesAndInspectsMetadataWithoutDecrypting", async () => {
    const clientRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: manifestPath,
      configDirectory: appDir,
      keyring: new InMemoryKeyring()
    });
    expect(clientRes.ok).toBe(true);
    if (!clientRes.ok) return;
    const config = clientRes.value;

    expect((await config.set("database", "host", "localhost")).ok).toBe(true);
    expect((await config.set("database", "password", "super-secret", { provider: "aesLocal" })).ok).toBe(true);

    expect(ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "common-smtp", "shared/common-smtp.json").ok).toBe(true);
    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-smtp").ok).toBe(true);

    const snapshot = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.value.applications).toHaveLength(1);
    expect(snapshot.value.applications[0]?.name).toBe("orders");
    expect(snapshot.value.keyVaults).toEqual([]);

    const namespaces = ConfigurationManifestAdmin.listApplicationNamespaces(manifestPath, "orders");
    expect(namespaces.ok).toBe(true);
    if (!namespaces.ok) return;
    expect(namespaces.value).toContainEqual({ namespace: "database", isShared: false, existsOnDisk: true });
    expect(namespaces.value).toContainEqual({ namespace: "common-smtp", isShared: true, existsOnDisk: false });

    const metadata = await config.listEntryMetadata("database");
    expect(metadata.ok).toBe(true);
    if (!metadata.ok) return;
    expect(metadata.value).toEqual([
      { key: "host", provider: "plaintext", isSecret: false, reauthRequired: false },
      { key: "password", provider: "aesLocal", isSecret: true, reauthRequired: false }
    ]);
  });

  it("manifestAdmin_v011EndToEndAppCrudSharePromoteScanVaultHealthAndClearCache", async () => {
    const keyring = new InMemoryKeyring();

    // 1. Provision applications via setApplication
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders", undefined, 5000).ok).toBe(true);
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "billing", undefined, 5000).ok).toBe(true);

    // 2. Configure root Bitwarden vault and write owned smtp settings in orders
    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          {
            name: "bws-shared",
            kind: "bitwarden-secrets",
            settings: { projectId: "proj-ops" },
            secrets: { accessToken: "bws-machine-token" }
          },
          { keyring }
        )
      ).ok
    ).toBe(true);

    let currentVaultSecret = "initial-api-key";
    let vaultFetches = 0;
    const customVault: IVaultProvider = {
      name: "bws-shared",
      async getSecret(): Promise<Result<string>> {
        vaultFetches++;
        return ok(currentVaultSecret);
      },
      async setSecret(_name: string, val: string): Promise<Result<void>> {
        currentVaultSecret = val;
        return ok(undefined);
      },
      async deleteSecret(): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>> {
        return ok({ deleted: true, retained: false });
      },
      async listSecrets() {
        return ok([{ id: "sec-1", key: "smtp/apiKey", projectId: "proj-ops" }]);
      }
    };
    const customFactory: IVaultProviderFactory = {
      kind: "bitwarden-secrets",
      create(_opts: VaultOptions): Result<IVaultProvider> {
        return ok(customVault);
      }
    };

    const ordersRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: manifestPath,
      keyring,
      manifestKeyring: keyring,
      vaultFactories: [customFactory]
    });
    expect(ordersRes.ok).toBe(true);
    if (!ordersRes.ok) return;
    const ordersClient = ordersRes.value;

    expect((await ordersClient.set("smtp", "host", "smtp.nyssa.internal")).ok).toBe(true);
    expect((await ordersClient.set("smtp", "apiKey", "initial-api-key", { provider: "bws-shared" })).ok).toBe(true);

    // 3. Promote orders' smtp.json to shared/smtp.json and attach to billing
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "smtp", "billing", "orders").ok).toBe(true);

    const billingRes = await ConfigurationClient.initialize({
      applicationName: "billing",
      configManifest: manifestPath,
      keyring,
      manifestKeyring: keyring,
      vaultFactories: [customFactory]
    });
    expect(billingRes.ok).toBe(true);
    if (!billingRes.ok) return;
    const billingClient = billingRes.value;

    expect((await billingClient.get("smtp", "host")).value).toBe("smtp.nyssa.internal");
    expect((await billingClient.get("smtp", "apiKey")).value).toBe("initial-api-key");
    expect(vaultFetches).toBe(1);

    // 4. Rotate vault value and verify clearCache forces fresh fetch
    currentVaultSecret = "rotated-api-key";
    expect((await billingClient.get("smtp", "apiKey")).value).toBe("initial-api-key");
    billingClient.clearCache();
    expect((await billingClient.get("smtp", "apiKey")).value).toBe("rotated-api-key");
    expect(vaultFetches).toBe(2);

    // 5. Scan vault metadata & check manifest health
    const scanned = await ConfigurationManifestAdmin.scanVault(manifestPath, "bws-shared", {
      keyring,
      vaultFactories: [customFactory]
    });
    expect(scanned.ok).toBe(true);
    if (scanned.ok) {
      expect(scanned.value).toEqual([{ id: "sec-1", key: "smtp/apiKey", projectId: "proj-ops" }]);
    }

    const health = ConfigurationManifestAdmin.checkHealth(manifestPath);
    expect(health.ok).toBe(true);
    if (health.ok) {
      expect(health.value.exists).toBe(true);
      expect(health.value.isPrivateFile).toBe(true);
      expect(health.value.applicationCount).toBe(2);
      expect(health.value.vaultCount).toBe(1);
      expect(health.value.sharedNamespaceCount).toBe(1);
      expect(health.value.issues).toEqual([]);
    }

    // 6. Unshare from orders and remove billing -> cleans up registry while keeping shared/smtp.json
    expect(ConfigurationManifestAdmin.unshareNamespace(manifestPath, "smtp", "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.removeApplication(manifestPath, "billing").ok).toBe(true);
    const sharedFile = path.join(path.dirname(manifestPath), "shared", "smtp.json");
    expect(fs.existsSync(sharedFile)).toBe(true);
  });
});
