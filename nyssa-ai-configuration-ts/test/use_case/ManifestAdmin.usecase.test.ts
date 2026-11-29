// Responsibility: Use-case test manifest-admin inspection, shared-namespace registration/attachment, and entry metadata enumeration without decrypting secrets.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { InMemoryKeyring } from "../../src/keyring/InMemoryKeyring.js";
import { ConfigurationManifestAdmin } from "../../src/manifest/ConfigurationManifestAdmin.js";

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
});
