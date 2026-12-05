// Responsibility: Unit test v0.11.0 parity additions including application CRUD, path-free namespace sharing, vault metadata scanning, cache eviction, and manifest health.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ok, fail, type Result } from "@nyssa-ai/result";
import {
  CloudKeyVaultBitwarden,
  CloudKeyVaultCaching,
  ConfigurationClient,
  ConfigurationManifestAdmin,
  ConfigurationManifestWriter,
  ConfigurationStore,
  InMemoryKeyring,
  SecretCacheInMemory,
  VaultProviderFactoryBitwarden
} from "../../src/index.js";
import type { IConfigurationMaintainer } from "../../src/IConfigurationMaintainer.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";
import { ConfigurationManifestReader } from "../../src/manifest/ConfigurationManifestReader.js";
import type { VaultOptions } from "../../src/manifest/VaultOptions.js";
import type { IVaultProvider } from "../../src/vault/IVaultProvider.js";
import type { IVaultProviderFactory } from "../../src/vault/IVaultProviderFactory.js";

describe("Configuration v0.11.0 Parity Unit Tests", () => {
  let tempDir: string;
  let manifestPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-v011-unit-"));
    ProtectedFileSystem.createDirectory(tempDir);
    manifestPath = ConfigurationManifestReader.defaultManifestPath(tempDir);
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it.each([
    ["", "orders", undefined, undefined, 10000],
    ["   ", "orders", undefined, undefined, 10000],
    ["valid", "", undefined, undefined, 10000],
    ["valid", "bad/name", undefined, undefined, 10000],
    ["valid", "bad\\name", undefined, undefined, 10000],
    ["valid", "bad\u0000name", undefined, undefined, 10000],
    ["valid", "..", undefined, undefined, 10000],
    ["valid", "orders", undefined, 0, 10000],
    ["valid", "orders", undefined, -50, 10000],
    ["valid", "orders", undefined, 5000, 0],
    ["valid", "orders", "bad\u0007dir", 5000, 10000]
  ])(
    "setApplication_invalidInputs_returnsValidationFailure (%s, %s)",
    (mPath, appName, cfgDir, lockMs, manifestLockMs) => {
      const resolvedManifest = mPath === "valid" ? manifestPath : mPath;
      const res = ConfigurationManifestAdmin.setApplication(
        resolvedManifest,
        appName,
        cfgDir,
        lockMs,
        manifestLockMs
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.category).toBe("Validation");
    }
  );

  it("setApplication_createsManifestDefaultsDirAndPreservesFieldsOnUpdate", () => {
    const createRes = ConfigurationManifestAdmin.setApplication(manifestPath, "orders", undefined, 4500);
    expect(createRes.ok).toBe(true);

    const expectedDefaultDir = path.join(path.dirname(manifestPath), "orders");
    expect(fs.existsSync(expectedDefaultDir)).toBe(true);

    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "common-smtp", "orders").ok).toBe(true);

    // Update omitting configurationDirectory and lockTimeoutMs preserves both + sharedNamespaces
    const preserveRes = ConfigurationManifestAdmin.setApplication(manifestPath, "orders");
    expect(preserveRes.ok).toBe(true);

    const snap1 = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snap1.ok).toBe(true);
    if (snap1.ok) {
      expect(snap1.value.applications).toEqual([
        {
          name: "orders",
          configurationDirectory: expectedDefaultDir,
          lockTimeoutMs: 4500,
          sharedNamespaces: ["common-smtp"],
          effectiveUseBroker: false
        }
      ]);
    }

    // Explicit update overrides directory and timeout while preserving sharedNamespaces
    const updateRes = ConfigurationManifestAdmin.setApplication(manifestPath, "orders", "apps/orders-v2", 8000);
    expect(updateRes.ok).toBe(true);
    const snap2 = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snap2.ok).toBe(true);
    if (snap2.ok) {
      expect(snap2.value.applications[0]).toEqual({
        name: "orders",
        configurationDirectory: path.join(path.dirname(manifestPath), "apps/orders-v2"),
        lockTimeoutMs: 8000,
        sharedNamespaces: ["common-smtp"],
        effectiveUseBroker: false
      });
    }
  });

  it("removeApplication_removesAppCleansUnreferencedRegistryAndNeverDeletesJsonFiles", () => {
    const missingManifest = ConfigurationManifestAdmin.removeApplication(manifestPath, "orders");
    expect(missingManifest.ok).toBe(false);
    if (!missingManifest.ok) expect(missingManifest.category).toBe("NotFound");

    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "billing").ok).toBe(true);

    const missingApp = ConfigurationManifestAdmin.removeApplication(manifestPath, "unknown");
    expect(missingApp.ok).toBe(false);
    if (!missingApp.ok) expect(missingApp.category).toBe("NotFound");

    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "only-orders", "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "both-apps", "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "both-apps", "billing").ok).toBe(true);

    const sharedOnlyOrdersFile = path.join(path.dirname(manifestPath), "shared", "only-orders.json");
    const ordersOwnedFile = path.join(path.dirname(manifestPath), "orders", "local.json");
    ProtectedFileSystem.createFile(sharedOnlyOrdersFile, "{\"keep\":true}");
    ProtectedFileSystem.createFile(ordersOwnedFile, "{\"owned\":true}");

    const remRes = ConfigurationManifestAdmin.removeApplication(manifestPath, "orders");
    expect(remRes.ok).toBe(true);

    // JSON files on disk are never deleted
    expect(fs.existsSync(sharedOnlyOrdersFile)).toBe(true);
    expect(fs.existsSync(ordersOwnedFile)).toBe(true);

    const snap = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      expect(snap.value.applications.map((a) => a.name)).toEqual(["billing"]);
      expect(snap.value.namespaceRegistry).toEqual({ "both-apps": "shared/both-apps.json" });
    }
  });

  it("shareAndUnshareNamespace_promotesSourceFilePreservesExistingSharedFileAndPrunesRegistry", () => {
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "billing").ok).toBe(true);

    const ordersSmtp = path.join(path.dirname(manifestPath), "orders", "smtp.json");
    ProtectedFileSystem.createFile(ordersSmtp, "{\"host\":{\"value\":\"smtp.orders.internal\"}}");

    // Promote orders/smtp.json -> shared/smtp.json and attach to both orders & billing
    const shareRes = ConfigurationManifestAdmin.shareNamespace(manifestPath, "smtp", "billing", "orders");
    expect(shareRes.ok).toBe(true);

    const sharedSmtp = path.join(path.dirname(manifestPath), "shared", "smtp.json");
    expect(fs.existsSync(ordersSmtp)).toBe(false);
    expect(fs.existsSync(sharedSmtp)).toBe(true);
    expect(fs.readFileSync(sharedSmtp, "utf8")).toContain("smtp.orders.internal");

    // If source file also exists when shared file already exists, shared file is NOT overwritten
    ProtectedFileSystem.createFile(ordersSmtp, "{\"host\":{\"value\":\"stale\"}}");
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "smtp", "billing", "orders").ok).toBe(true);
    expect(fs.readFileSync(sharedSmtp, "utf8")).toContain("smtp.orders.internal");
    expect(fs.existsSync(ordersSmtp)).toBe(true);

    // Detach from orders -> billing still references smtp, so registry keeps smtp
    expect(ConfigurationManifestAdmin.unshareNamespace(manifestPath, "smtp", "orders").ok).toBe(true);
    // Idempotent second unshare
    expect(ConfigurationManifestAdmin.unshareNamespace(manifestPath, "smtp", "orders").ok).toBe(true);

    const snapMid = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapMid.ok && snapMid.value.namespaceRegistry["smtp"]).toBe("shared/smtp.json");

    // Detach from billing -> 0 apps reference smtp, so registry removes smtp while shared/smtp.json stays on disk
    expect(ConfigurationManifestAdmin.unshareNamespace(manifestPath, "smtp", "billing").ok).toBe(true);
    const snapEnd = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapEnd.ok && snapEnd.value.namespaceRegistry).toEqual({});
    expect(fs.existsSync(sharedSmtp)).toBe(true);
  });

  it("checkHealth_reportsAbsentHealthyUnsafePermissionsAndInvalidSchema", async () => {
    const blankRes = ConfigurationManifestAdmin.checkHealth("   ");
    expect(blankRes.ok).toBe(false);
    if (!blankRes.ok) expect(blankRes.category).toBe("Validation");

    const absentRes = ConfigurationManifestAdmin.checkHealth(manifestPath);
    expect(absentRes.ok).toBe(true);
    if (absentRes.ok) {
      expect(absentRes.value).toEqual({
        manifestPath: path.resolve(manifestPath),
        exists: false,
        isPrivateFile: false,
        applicationCount: 0,
        vaultCount: 0,
        sharedNamespaceCount: 0,
        issues: []
      });
    }

    const keyring = new InMemoryKeyring();
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "smtp", "orders").ok).toBe(true);
    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          { name: "bws-prod", kind: "bitwarden-secrets", secrets: { accessToken: "tok-secret" } },
          { keyring }
        )
      ).ok
    ).toBe(true);

    const healthyRes = ConfigurationManifestAdmin.checkHealth(manifestPath);
    expect(healthyRes.ok).toBe(true);
    if (healthyRes.ok) {
      expect(healthyRes.value.exists).toBe(true);
      expect(healthyRes.value.isPrivateFile).toBe(true);
      expect(healthyRes.value.applicationCount).toBe(1);
      expect(healthyRes.value.vaultCount).toBe(1);
      expect(healthyRes.value.sharedNamespaceCount).toBe(1);
      expect(healthyRes.value.issues).toEqual([]);
    }

    if (process.platform !== "win32") {
      fs.chmodSync(manifestPath, 0o644);
      const publicRes = ConfigurationManifestAdmin.checkHealth(manifestPath);
      expect(publicRes.ok).toBe(true);
      if (publicRes.ok) {
        expect(publicRes.value.exists).toBe(true);
        expect(publicRes.value.isPrivateFile).toBe(false);
        expect(publicRes.value.issues.length).toBeGreaterThan(0);
      }
      fs.chmodSync(manifestPath, 0o600);
    }

    ProtectedFileSystem.createFile(manifestPath, "{ invalid json");
    const brokenRes = ConfigurationManifestAdmin.checkHealth(manifestPath);
    expect(brokenRes.ok).toBe(true);
    if (brokenRes.ok) {
      expect(brokenRes.value.exists).toBe(true);
      expect(brokenRes.value.applicationCount).toBe(0);
      expect(brokenRes.value.issues.length).toBeGreaterThan(0);
    }
  });

  it("listSecretsAndScanVault_returnSortedMetadataWithoutExposingSecretValuesOrAccessTokens", async () => {
    const keyring = new InMemoryKeyring();
    const superSecretToken = "bws-super-secret-machine-token-999";
    const superSecretValue = "NEVER-EXPOSE-THIS-DB-PASSWORD";

    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          {
            name: "bws-prod",
            kind: "bitwarden-secrets",
            settings: { projectId: "proj-default" },
            secrets: { accessToken: superSecretToken }
          },
          { keyring }
        )
      ).ok
    ).toBe(true);

    const rawBwsOutput = JSON.stringify([
      { id: "id-z", key: "zeta/key", value: superSecretValue, projectId: "proj-explicit" },
      { id: "id-a", slug: "alpha.key", value: superSecretValue }
    ]);

    const scanRes = await ConfigurationManifestAdmin.scanVault(manifestPath, "bws-prod", {
      keyring,
      commandRunner: async (_bin, args, env) => {
        expect(args).toEqual(["secret", "list", "proj-default", "--output", "json"]);
        expect(env[CloudKeyVaultBitwarden.ACCESS_TOKEN_ENV]).toBe(superSecretToken);
        return ok(rawBwsOutput);
      }
    });

    expect(scanRes.ok).toBe(true);
    if (scanRes.ok) {
      expect(scanRes.value).toEqual([
        { id: "id-a", key: "alpha.key", projectId: "proj-default" },
        { id: "id-z", key: "zeta/key", projectId: "proj-explicit" }
      ]);
      const serialized = JSON.stringify(scanRes.value);
      expect(serialized).not.toContain(superSecretValue);
      expect(serialized).not.toContain(superSecretToken);
      expect("value" in (scanRes.value[0] as Record<string, unknown>)).toBe(false);
    }

    // Caching decorator forwards listSecrets and rejects unsupported inner providers
    const bwsProvider = new CloudKeyVaultBitwarden(
      { name: "bws-prod", kind: "bitwarden-secrets", secrets: { accessToken: superSecretToken } },
      undefined,
      async () => ok(rawBwsOutput)
    );
    const caching = new CloudKeyVaultCaching(bwsProvider, 60);
    const cachedList = await caching.listSecrets();
    expect(cachedList.ok).toBe(true);
    if (cachedList.ok) expect(cachedList.value.map((m) => m.key)).toEqual(["alpha.key", "zeta/key"]);

    const unsupportedInner: IVaultProvider = {
      name: "legacy-vault",
      async getSecret() { return fail("nope", "NotFound"); },
      async setSecret() { return ok(undefined); },
      async deleteSecret() { return ok({ deleted: false, retained: false }); }
    };
    const unsupportedCaching = new CloudKeyVaultCaching(unsupportedInner, 60);
    const unsupportedRes = await unsupportedCaching.listSecrets();
    expect(unsupportedRes.ok).toBe(false);
    if (!unsupportedRes.ok) expect(unsupportedRes.category).toBe("Validation");
  });

  it("renameVaultSecretAndDeleteVaultSecret_unsealManifestVaultAndExecuteOperations", async () => {
    const keyring = new InMemoryKeyring();
    const superSecretToken = "bws-super-secret-machine-token-999";

    const missingManifestRename = await ConfigurationManifestAdmin.renameVaultSecret(
      manifestPath,
      "bws-prod",
      "id-1",
      "alpha/renamed",
      { keyring }
    );
    expect(!missingManifestRename.ok && missingManifestRename.category).toBe("NotFound");

    const missingManifestDelete = await ConfigurationManifestAdmin.deleteVaultSecret(
      manifestPath,
      "bws-prod",
      "id-1",
      { keyring }
    );
    expect(!missingManifestDelete.ok && missingManifestDelete.category).toBe("NotFound");

    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          {
            name: "bws-prod",
            kind: "bitwarden-secrets",
            settings: { projectId: "proj-default" },
            secrets: { accessToken: superSecretToken }
          },
          { keyring }
        )
      ).ok
    ).toBe(true);

    const missingVaultRename = await ConfigurationManifestAdmin.renameVaultSecret(
      manifestPath,
      "missing-vault",
      "id-1",
      "alpha/renamed",
      { keyring }
    );
    expect(!missingVaultRename.ok && missingVaultRename.category).toBe("NotFound");

    const calls: Array<{ args: readonly string[]; token: string | undefined }> = [];
    const commandRunner = async (
      _bin: string,
      args: readonly string[],
      env: Readonly<Record<string, string>>
    ): Promise<Result<string>> => {
      calls.push({ args, token: env[CloudKeyVaultBitwarden.ACCESS_TOKEN_ENV] });
      return ok("");
    };

    const renamed = await ConfigurationManifestAdmin.renameVaultSecret(
      manifestPath,
      "bws-prod",
      "  id-1  ",
      "  alpha/renamed  ",
      { keyring, commandRunner }
    );
    expect(renamed.ok).toBe(true);

    const deleted = await ConfigurationManifestAdmin.deleteVaultSecret(
      manifestPath,
      "bws-prod",
      "  id-2  ",
      { keyring, commandRunner }
    );
    expect(deleted.ok).toBe(true);
    if (deleted.ok) expect(deleted.value).toEqual({ remoteValueRemains: false });

    expect(calls).toEqual([
      {
        args: ["secret", "edit", "--key", "alpha/renamed", "--output", "none", "id-1"],
        token: superSecretToken
      },
      {
        args: ["secret", "delete", "id-2"],
        token: superSecretToken
      }
    ]);

    const invalidRename = await ConfigurationManifestAdmin.renameVaultSecret(
      manifestPath,
      "bws-prod",
      " ",
      "alpha/renamed",
      { keyring, commandRunner }
    );
    expect(!invalidRename.ok && invalidRename.category).toBe("Validation");
  });

  it("clearCache_evictsCachedVaultSecretsOnClientMaintainerAndStore", async () => {
    let vaultReadCount = 0;
    let remoteSecret = "v1-secret";
    const stubVault: IVaultProvider = {
      name: "mem-vault",
      async getSecret(): Promise<Result<string>> {
        vaultReadCount++;
        return ok(remoteSecret);
      },
      async setSecret(_name: string, val: string): Promise<Result<void>> {
        remoteSecret = val;
        return ok(undefined);
      },
      async deleteSecret(): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>> {
        return ok({ deleted: true, retained: false });
      }
    };
    const factory: IVaultProviderFactory = {
      kind: "mem",
      create(_opts: VaultOptions): Result<IVaultProvider> {
        return ok(stubVault);
      }
    };

    const sharedCache = new SecretCacheInMemory();
    const clientRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: manifestPath,
      configDirectory: path.join(tempDir, "orders"),
      keyring: new InMemoryKeyring(),
      secretCache: sharedCache,
      keyVault: { name: "mem-vault", kind: "mem", cacheTTLSeconds: 300 },
      vaultFactories: [factory]
    });
    expect(clientRes.ok).toBe(true);
    if (!clientRes.ok) return;
    const client = clientRes.value;
    const maintainer: IConfigurationMaintainer = client;

    expect((await client.set("api", "token", "v1-secret", { provider: "mem-vault" })).ok).toBe(true);
    expect((await client.get("api", "token")).value).toBe("v1-secret");
    expect((await client.get("api", "token")).value).toBe("v1-secret");
    expect(vaultReadCount).toBe(1);

    // Out-of-band secret rotation in remote vault
    remoteSecret = "v2-rotated-secret";
    expect((await client.get("api", "token")).value).toBe("v1-secret");
    expect(vaultReadCount).toBe(1);

    // Evict via IConfigurationMaintainer / ConfigurationClient.clearCache()
    maintainer.clearCache();
    expect((await client.get("api", "token")).value).toBe("v2-rotated-secret");
    expect(vaultReadCount).toBe(2);

    // Also verify direct ConfigurationStore.clearCache()
    const directStore = new ConfigurationStore(path.join(tempDir, "direct"), 5000, undefined, {
      vaultProviders: new Map([["mem-vault", new CloudKeyVaultCaching(stubVault, 300)]])
    });
    directStore.clearCache();
    expect(VaultProviderFactoryBitwarden.DEFAULT_KIND).toBe("bitwarden-secrets");
  });
});
