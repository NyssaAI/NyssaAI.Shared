// Responsibility: Unit test keyring custody isolation across local application manifests, user master manifests, and shared namespaces.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { ok, type Result } from "@nyssa-ai/result";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { ConfigurationCipherAesGcm } from "../../src/encryption/ConfigurationCipherAesGcm.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";
import type { IKeyring } from "../../src/keyring/IKeyring.js";
import { KeyringDefault } from "../../src/keyring/KeyringDefault.js";
import { ConfigurationManifestAdmin } from "../../src/manifest/ConfigurationManifestAdmin.js";
import { ConfigurationManifestReader } from "../../src/manifest/ConfigurationManifestReader.js";

function computeLocalKeyName(applicationName: string, localManifestPath: string): string {
  let manifestDir = path.resolve(path.dirname(localManifestPath))
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (process.platform === "win32") {
    manifestDir = manifestDir.toLowerCase();
  }
  const hex16 = crypto.createHash("sha256").update(manifestDir, "utf8").digest("hex").slice(0, 16);
  return `${applicationName}@local:${hex16}`;
}

class RecordingKeyring implements IKeyring {
  private readonly _store = new Map<string, Buffer>();

  public contains(service: string, account: string): boolean {
    return this._store.has(`${service}/${account}`);
  }

  public getStoredBuffer(service: string, account: string): Buffer | undefined {
    const val = this._store.get(`${service}/${account}`);
    return val ? Buffer.from(val) : undefined;
  }

  public async get(service: string, account: string): Promise<Result<Buffer | null>> {
    const entry = this._store.get(`${service}/${account}`);
    return ok(entry ? Buffer.from(entry) : null);
  }

  public async set(service: string, account: string, secret: Buffer): Promise<Result<void>> {
    this._store.set(`${service}/${account}`, Buffer.from(secret));
    return ok(undefined);
  }

  public async delete(service: string, account: string): Promise<Result<void>> {
    this._store.delete(`${service}/${account}`);
    return ok(undefined);
  }
}

describe("ScopedKeyringCustody", () => {
  let homeDir: string;
  let prevUserProfile: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-scoped-keyring-"));
    ProtectedFileSystem.createDirectory(homeDir);
    const fakeProfile = path.join(homeDir, "os-home");
    ProtectedFileSystem.createDirectory(fakeProfile);
    prevUserProfile = process.env["USERPROFILE"];
    prevHome = process.env["HOME"];
    process.env["USERPROFILE"] = fakeProfile;
    process.env["HOME"] = fakeProfile;
  });

  afterEach(() => {
    if (prevUserProfile === undefined) {
      delete process.env["USERPROFILE"];
    } else {
      process.env["USERPROFILE"] = prevUserProfile;
    }
    if (prevHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = prevHome;
    }
    try {
      fs.rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("localApplicationManifest_usesDirectoryScopedKeyringSlotIsolatedFromUserMasterManifest", async () => {
    const keyring = new RecordingKeyring();

    const masterManifest = ConfigurationManifestReader.defaultManifestPath(path.join(homeDir, "user-home"));
    const masterDir = path.join(homeDir, "master-orders");
    expect(ConfigurationManifestAdmin.setApplication(masterManifest, "orders", masterDir).ok).toBe(true);

    const runtimeRoot = path.join(homeDir, "deployed-service");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    expect(ConfigurationManifestAdmin.setApplication(localManifest, "orders", "orders-local-data").ok).toBe(true);

    // 1. User Master Manifest path uses ("nyssa-ai-configuration", "orders")
    const masterInitRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: masterManifest,
      keyring
    });
    expect(masterInitRes.ok).toBe(true);
    if (!masterInitRes.ok) return;

    const masterConfig = masterInitRes.value;
    expect((await masterConfig.set("database", "password", "master-secret", { provider: "aesLocal" })).ok).toBe(true);
    expect((await masterConfig.get("database", "password")).throwIfError()).toBe("master-secret");

    expect(keyring.contains(KeyringDefault.SERVICE_NAME, "orders")).toBe(true);
    const masterKeyMaterial = keyring.getStoredBuffer(KeyringDefault.SERVICE_NAME, "orders")!;
    expect(masterKeyMaterial).toBeDefined();

    // 2. Local Application Manifest path uses ("nyssa-ai-configuration", "orders@local:<16-hex>")
    const localInitRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      runtimeRoot,
      keyring
    });
    expect(localInitRes.ok).toBe(true);
    if (!localInitRes.ok) return;

    const localConfig = localInitRes.value;
    expect((await localConfig.set("database", "password", "local-secret", { provider: "aesLocal" })).ok).toBe(true);
    expect((await localConfig.get("database", "password")).throwIfError()).toBe("local-secret");

    const expectedLocalKey = computeLocalKeyName("orders", localManifest);
    expect(keyring.contains(KeyringDefault.SERVICE_NAME, expectedLocalKey)).toBe(true);
    const localKeyMaterial = keyring.getStoredBuffer(KeyringDefault.SERVICE_NAME, expectedLocalKey)!;
    expect(localKeyMaterial).toBeDefined();
    expect(localKeyMaterial.equals(masterKeyMaterial)).toBe(false);
    expect(keyring.getStoredBuffer(KeyringDefault.SERVICE_NAME, "orders")!.equals(masterKeyMaterial)).toBe(true);

    // Re-opening master still reads master-secret cleanly.
    const masterVerifyRes = await ConfigurationClient.initialize({
      applicationName: "orders",
      configManifest: masterManifest,
      keyring
    });
    expect(masterVerifyRes.ok).toBe(true);
    if (!masterVerifyRes.ok) return;
    expect((await masterVerifyRes.value.get("database", "password")).throwIfError()).toBe("master-secret");
  });

  it("sharedNamespace_twoSameUserApps_sealAndUnsealAesLocalEntriesViaSharedKeyringSlot", async () => {
    const keyring = new RecordingKeyring();
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);

    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "app-alpha").ok).toBe(true);
    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "app-beta").ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "common-db", "app-alpha").ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "common-db", "app-beta").ok).toBe(true);

    const alphaRes = await ConfigurationClient.initialize({
      applicationName: "app-alpha",
      configManifest: manifestPath,
      keyring
    });
    expect(alphaRes.ok).toBe(true);
    if (!alphaRes.ok) return;

    const betaRes = await ConfigurationClient.initialize({
      applicationName: "app-beta",
      configManifest: manifestPath,
      keyring
    });
    expect(betaRes.ok).toBe(true);
    if (!betaRes.ok) return;

    const alpha = alphaRes.value;
    const beta = betaRes.value;

    expect((await alpha.set("common-db", "password", "shared-secret-v1", { provider: "aesLocal" })).ok).toBe(true);
    expect((await alpha.set("private-ns", "token", "alpha-private-secret", { provider: "aesLocal" })).ok).toBe(true);

    // Verify shared keyring slot exists and is distinct from app-alpha's private key.
    expect(keyring.contains(KeyringDefault.SERVICE_NAME, "_shared/common-db")).toBe(true);
    expect(keyring.contains(KeyringDefault.SERVICE_NAME, "app-alpha")).toBe(true);
    const sharedKeyBytes = keyring.getStoredBuffer(KeyringDefault.SERVICE_NAME, "_shared/common-db")!;
    const alphaKeyBytes = keyring.getStoredBuffer(KeyringDefault.SERVICE_NAME, "app-alpha")!;
    expect(sharedKeyBytes.equals(alphaKeyBytes)).toBe(false);

    // Verify AAD is ("shared/common-db", "password") on the sealed disk entry.
    const sharedFile = path.join(path.dirname(manifestPath), "shared", "common-db.json");
    const sharedDoc = JSON.parse(fs.readFileSync(sharedFile, "utf8")) as {
      password: { value: string };
    };
    const sealedCiphertext = sharedDoc.password.value;
    const cipher = ConfigurationCipherAesGcm.create(sharedKeyBytes).throwIfError();
    expect(cipher.open(sealedCiphertext, "shared/common-db", "password").throwIfError()).toBe("shared-secret-v1");
    expect(cipher.open(sealedCiphertext, "common-db", "password").ok).toBe(false);

    // Beta unseals alpha's shared secret and rotates it while preserving aesLocal.
    expect((await beta.get("common-db", "password")).throwIfError()).toBe("shared-secret-v1");
    expect((await beta.set("common-db", "password", "shared-secret-v2")).ok).toBe(true);

    // Alpha reads beta's rotated secret.
    expect((await alpha.get("common-db", "password")).throwIfError()).toBe("shared-secret-v2");

    // Unlisted private namespace remains isolated to app-alpha.
    const missingRes = await beta.get("private-ns", "token");
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.category).toBe("NotFound");
    }
  });
});
