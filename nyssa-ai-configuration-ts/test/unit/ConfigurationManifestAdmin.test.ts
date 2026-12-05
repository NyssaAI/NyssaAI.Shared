// Responsibility: Unit test ConfigurationManifestAdmin, autoProvisionApplication, listEntryMetadata, and trailing-dot namespace validation.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ok, fail, type Result } from "@nyssa-ai/result";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";
import { InMemoryKeyring } from "../../src/keyring/InMemoryKeyring.js";
import { ConfigurationManifestAdmin } from "../../src/manifest/ConfigurationManifestAdmin.js";
import { ConfigurationManifestReader } from "../../src/manifest/ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "../../src/manifest/ConfigurationManifestWriter.js";
import type { IVaultProvider } from "../../src/vault/IVaultProvider.js";
import type { IVaultProviderFactory } from "../../src/vault/IVaultProviderFactory.js";
import type { VaultOptions } from "../../src/manifest/VaultOptions.js";

describe("ConfigurationManifestAdmin and v0.9.0 Parity", () => {
  let tempDir: string;
  let manifestPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-admin-ts-"));
    ProtectedFileSystem.createDirectory(tempDir);
    manifestPath = ConfigurationManifestReader.defaultManifestPath(tempDir);
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("readManifest_whenAbsent_returnsEmptySnapshot", () => {
    const snapshotRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshotRes.ok).toBe(true);
    if (!snapshotRes.ok) return;
    expect(snapshotRes.value.applications).toEqual([]);
    expect(snapshotRes.value.keyVaults).toEqual([]);
    expect(snapshotRes.value.namespaceRegistry).toEqual({});
    expect(snapshotRes.value.broker).toEqual({ isEnabled: false, endpoint: undefined });
  });

  it("readManifest_whenPopulated_returnsAppsVaultSecretNamesAndRegistryWithoutUnsealing", async () => {
    const keyring = new InMemoryKeyring();
    expect(ConfigurationManifestWriter.setConfigurationDirectory(manifestPath, "orders", "apps/orders").ok).toBe(true);
    const setVaultRes = await ConfigurationManifestWriter.setVault(
      manifestPath,
      {
        name: "bws-prod",
        kind: "bitwarden-secrets",
        endpoint: "https://vault.example.test",
        credential: "oauth/bws",
        cacheTTLSeconds: 30,
        secrets: { accessToken: "secret-token-never-exposed" }
      },
      { keyring }
    );
    expect(setVaultRes.ok).toBe(true);
    expect(ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "common-smtp", "shared/common-smtp.json").ok).toBe(true);
    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-smtp").ok).toBe(true);

    const snapshotRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshotRes.ok).toBe(true);
    if (!snapshotRes.ok) return;

    expect(snapshotRes.value.applications).toHaveLength(1);
    const app = snapshotRes.value.applications[0]!;
    expect(app.name).toBe("orders");
    expect(app.configurationDirectory).toBe(path.resolve(path.dirname(path.resolve(manifestPath)), "apps/orders"));
    expect(app.sharedNamespaces).toEqual(["common-smtp"]);
    expect(app.effectiveUseBroker).toBe(false);
    expect(Object.prototype.propertyIsEnumerable.call(app, "effectiveUseBroker")).toBe(true);
    expect(Object.keys(app)).toContain("effectiveUseBroker");
    expect(snapshotRes.value.broker).toEqual({ isEnabled: false, endpoint: undefined });

    expect(snapshotRes.value.keyVaults).toHaveLength(1);
    const vault = snapshotRes.value.keyVaults[0]!;
    expect(vault.name).toBe("bws-prod");
    expect(vault.kind).toBe("bitwarden-secrets");
    expect(vault.secretKeyNames).toEqual(["accessToken"]);
    expect(JSON.stringify(snapshotRes.value)).not.toContain("secret-token-never-exposed");
    expect(snapshotRes.value.namespaceRegistry["common-smtp"]).toBe("shared/common-smtp.json");
  });

  it("registerAndAttachSharedNamespace_validatesErrorsAndPreservesAcrossVaultUpdates", async () => {
    const keyring = new InMemoryKeyring();
    const badNs = ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "../bad", "shared/x.json");
    expect(badNs.ok).toBe(false);
    if (!badNs.ok) expect(badNs.category).toBe("Validation");

    const trailingDot = ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "trailing.", "shared/x.json");
    expect(trailingDot.ok).toBe(false);
    if (!trailingDot.ok) expect(trailingDot.category).toBe("Validation");

    const pointsToManifest = ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "good", manifestPath);
    expect(pointsToManifest.ok).toBe(false);
    if (!pointsToManifest.ok) expect(pointsToManifest.category).toBe("Validation");

    expect(ConfigurationManifestWriter.setConfigurationDirectory(manifestPath, "orders", "apps/orders").ok).toBe(true);
    const missingNs = ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "missing-ns");
    expect(missingNs.ok).toBe(false);
    if (!missingNs.ok) expect(missingNs.category).toBe("NotFound");

    expect(ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "common-smtp", "shared/common-smtp.json").ok).toBe(true);
    const missingApp = ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "missing-app", "common-smtp");
    expect(missingApp.ok).toBe(false);
    if (!missingApp.ok) expect(missingApp.category).toBe("NotFound");

    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-smtp").ok).toBe(true);
    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-smtp").ok).toBe(true);

    const setVault = await ConfigurationManifestWriter.setVault(manifestPath, { name: "v1", kind: "bitwarden" }, { keyring });
    expect(setVault.ok).toBe(true);

    const snapshot = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.value.namespaceRegistry["common-smtp"]).toBe("shared/common-smtp.json");
    expect(snapshot.value.applications[0]?.sharedNamespaces).toEqual(["common-smtp"]);
  });

  it("listApplicationNamespaces_returnsOwnedAndSharedNamespaces", () => {
    const appDir = path.join(tempDir, ".nyssa-ai", "apps", "orders");
    ProtectedFileSystem.createDirectory(appDir);
    ProtectedFileSystem.createFile(path.join(appDir, "database.json"), "{}");
    ProtectedFileSystem.createFile(path.join(appDir, ".ignored.json"), "{}");

    expect(ConfigurationManifestWriter.setConfigurationDirectory(manifestPath, "orders", "apps/orders").ok).toBe(true);
    expect(ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "common-smtp", "shared/common-smtp.json").ok).toBe(true);
    expect(ConfigurationManifestAdmin.registerSharedNamespace(manifestPath, "common-db", "shared/common-db.json").ok).toBe(true);
    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-smtp").ok).toBe(true);
    expect(ConfigurationManifestAdmin.attachSharedNamespace(manifestPath, "orders", "common-db").ok).toBe(true);

    const sharedDir = path.join(tempDir, ".nyssa-ai", "shared");
    ProtectedFileSystem.createDirectory(sharedDir);
    ProtectedFileSystem.createFile(path.join(sharedDir, "common-smtp.json"), "{}");

    const listRes = ConfigurationManifestAdmin.listApplicationNamespaces(manifestPath, "orders");
    expect(listRes.ok).toBe(true);
    if (!listRes.ok) return;
    expect(listRes.value).toEqual([
      { namespace: "common-db", isShared: true, existsOnDisk: false },
      { namespace: "common-smtp", isShared: true, existsOnDisk: true },
      { namespace: "database", isShared: false, existsOnDisk: true }
    ]);

    const missing = ConfigurationManifestAdmin.listApplicationNamespaces(manifestPath, "missing");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.category).toBe("NotFound");
  });

  it("autoProvisionApplicationFalse_doesNotCreateMissingApplicationSection", async () => {
    const initRes = await ConfigurationClient.initialize({
      applicationName: "unregistered-app",
      configManifest: manifestPath,
      configDirectory: path.join(tempDir, "unregistered"),
      keyring: new InMemoryKeyring(),
      autoProvisionApplication: false
    });
    expect(initRes.ok).toBe(false);
    if (!initRes.ok) expect(initRes.category).toBe("NotFound");
    expect(fs.existsSync(manifestPath)).toBe(false);
  });

  it("listEntryMetadata_returnsOrdinalMetadataWithoutReadingProviderValuesAndRejectsTrailingDot", async () => {
    let failReads = false;
    const stubVault: IVaultProvider = {
      name: "stub-vault",
      async getSecret(): Promise<Result<string>> {
        if (failReads) return fail("provider read must not be called", "Unexpected");
        return ok("secret-val");
      },
      async setSecret(): Promise<Result<void>> {
        return ok(undefined);
      },
      async deleteSecret(): Promise<Result<{ readonly deleted: boolean; readonly retained: boolean }>> {
        return ok({ deleted: true, retained: false });
      }
    };
    const factory: IVaultProviderFactory = {
      kind: "stub",
      create(_options: VaultOptions): Result<IVaultProvider> {
        return ok(stubVault);
      }
    };

    const clientRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: manifestPath,
      configDirectory: path.join(tempDir, "orders"),
      keyring: new InMemoryKeyring(),
      keyVault: { name: "stub-vault", kind: "stub" },
      vaultFactories: [factory]
    });
    expect(clientRes.ok).toBe(true);
    if (!clientRes.ok) return;
    const client = clientRes.value;

    expect((await client.set("mail", "host", "smtp.example.test")).ok).toBe(true);
    expect((await client.set("mail", "apiKey", "secret-val", { provider: "stub-vault" })).ok).toBe(true);
    expect((await client.set("mail", "password", "local-secret", { encrypted: true })).ok).toBe(true);

    failReads = true;
    const metaRes = await client.listEntryMetadata("mail");
    expect(metaRes.ok).toBe(true);
    if (!metaRes.ok) return;
    expect(metaRes.value).toEqual([
      { key: "apiKey", provider: "stub-vault", isSecret: true, reauthRequired: false },
      { key: "host", provider: "plaintext", isSecret: false, reauthRequired: false },
      { key: "password", provider: "aesLocal", isSecret: true, reauthRequired: false }
    ]);

    const absentRes = await client.listEntryMetadata("missing");
    expect(absentRes.ok).toBe(true);
    if (absentRes.ok) expect(absentRes.value).toEqual([]);

    const badNsRes = await client.get("trailing.", "host");
    expect(badNsRes.ok).toBe(false);
    if (!badNsRes.ok) expect(badNsRes.category).toBe("Validation");
  });
});
