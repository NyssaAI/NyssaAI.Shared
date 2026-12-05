// Responsibility: Unit test local manifest discovery precedence, broker routing policy truth table, broker policy admin mutations, health checks, and fail-closed unsafe local manifests.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";
import { InMemoryKeyring } from "../../src/keyring/InMemoryKeyring.js";
import { ConfigurationManifestAdmin } from "../../src/manifest/ConfigurationManifestAdmin.js";
import { ConfigurationManifestReader } from "../../src/manifest/ConfigurationManifestReader.js";
import { ConfigurationManifestWriter } from "../../src/manifest/ConfigurationManifestWriter.js";

function writePrivateManifest(manifestPath: string, json: string): void {
  const dir = path.dirname(manifestPath);
  expect(ProtectedFileSystem.createDirectory(dir).ok).toBe(true);
  expect(ProtectedFileSystem.createFile(manifestPath, json).ok).toBe(true);
}

describe("ManifestDiscoveryAndBrokerPolicy", () => {
  let homeDir: string;
  let prevUserProfile: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-broker-policy-"));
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

  it("resolveEffectiveManifestPath_explicitConfigManifestPinWins_overLocalApplicationManifest", () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    writePrivateManifest(localManifest, '{ "version": 1, "applications": {} }');
    const explicitManifest = path.join(homeDir, "explicit", "config-manifest.json");

    const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({
      runtimeRoot,
      configManifest: explicitManifest
    });

    expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(explicitManifest));
    expect(resolved.isLocalManifest).toBe(false);
  });

  it("resolveEffectiveManifestPath_explicitDefaultManifestPinWins_overLocalApplicationManifest", () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    writePrivateManifest(localManifest, '{ "version": 1, "applications": {} }');
    const defaultManifest = ConfigurationManifestReader.defaultManifestPath();

    const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({
      runtimeRoot,
      configManifest: defaultManifest
    });

    expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(defaultManifest));
    expect(resolved.isLocalManifest).toBe(false);
  });

  it("resolveEffectiveManifestPath_allowLocalManifestDiscoveryFalse_skipsLocalAndUsesDefault", () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    writePrivateManifest(localManifest, '{ "version": 1, "applications": {} }');

    const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({
      runtimeRoot,
      allowLocalManifestDiscovery: false
    });

    expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(ConfigurationManifestReader.defaultManifestPath()));
    expect(resolved.isLocalManifest).toBe(false);
  });

  it("resolveEffectiveManifestPath_localManifestPresent_winsAndSetsIsLocalManifestTrue", () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    writePrivateManifest(localManifest, '{ "version": 1, "applications": {} }');

    const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({
      runtimeRoot
    });

    expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(localManifest));
    expect(resolved.isLocalManifest).toBe(true);
  });

  it("resolveEffectiveManifestPath_localManifestAbsent_fallsBackToDefaultConfigManifest", () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    fs.mkdirSync(runtimeRoot, { recursive: true });

    const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({
      runtimeRoot
    });

    expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(ConfigurationManifestReader.defaultManifestPath()));
    expect(resolved.isLocalManifest).toBe(false);
  });

  it("readManifestAndReadApplication_evaluateBrokerTruthTableAndMakeDirectoryOptionalWhenBrokerEnabled", () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    writePrivateManifest(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          broker: {
            isEnabled: true,
            endpoint: "nyssa-config-custom"
          },
          applications: {
            "inherited-broker-app": {},
            "explicit-opt-out": {
              useBroker: false,
              configurationDirectory: "local-opt-out"
            },
            "explicit-opt-out-no-dir": {
              useBroker: false
            },
            "explicit-opt-in": {
              useBroker: true
            }
          }
        },
        null,
        2
      )
    );

    const snapshotRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshotRes.ok).toBe(true);
    if (!snapshotRes.ok) return;

    const snapshot = snapshotRes.value;
    expect(snapshot.broker?.isEnabled).toBe(true);
    expect(snapshot.broker?.endpoint).toBe("nyssa-config-custom");

    const inherited = snapshot.applications.find((app) => app.name === "inherited-broker-app");
    expect(inherited).toBeDefined();
    expect(inherited?.useBroker).toBeUndefined();
    expect(inherited?.effectiveUseBroker).toBe(true);
    expect(inherited?.configurationDirectory).toBe("");

    const optOut = snapshot.applications.find((app) => app.name === "explicit-opt-out");
    expect(optOut).toBeDefined();
    expect(optOut?.useBroker).toBe(false);
    expect(optOut?.effectiveUseBroker).toBe(false);

    const optIn = snapshot.applications.find((app) => app.name === "explicit-opt-in");
    expect(optIn).toBeDefined();
    expect(optIn?.useBroker).toBe(true);
    expect(optIn?.effectiveUseBroker).toBe(true);

    const readInherited = ConfigurationManifestReader.readApplication(manifestPath, "inherited-broker-app");
    expect(readInherited.ok).toBe(true);
    if (readInherited.ok) {
      expect(readInherited.value.effectiveUseBroker).toBe(true);
      expect(readInherited.value.brokerEndpoint).toBe("nyssa-config-custom");
    }

    const readOptOut = ConfigurationManifestReader.readApplication(manifestPath, "explicit-opt-out");
    expect(readOptOut.ok).toBe(true);
    if (readOptOut.ok) {
      expect(readOptOut.value.effectiveUseBroker).toBe(false);
    }

    const readOptOutMissingDir = ConfigurationManifestReader.readApplication(manifestPath, "explicit-opt-out-no-dir");
    expect(readOptOutMissingDir.ok).toBe(false);
    if (!readOptOutMissingDir.ok) {
      expect(readOptOutMissingDir.category).toBe("NotFound");
    }
  });

  it("readManifestAndReadApplication_whenGlobalBrokerDisabled_allowsPerAppUseBrokerTrue", () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    writePrivateManifest(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          broker: {
            isEnabled: false,
            endpoint: "nyssa-config-custom"
          },
          applications: {
            "local-default": {
              configurationDirectory: "local-default"
            },
            "broker-opt-in": {
              useBroker: true
            }
          }
        },
        null,
        2
      )
    );

    const snapshotRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(snapshotRes.ok).toBe(true);
    if (!snapshotRes.ok) return;

    const snapshot = snapshotRes.value;
    expect(snapshot.broker?.isEnabled).toBe(false);
    expect(snapshot.broker?.endpoint).toBe("nyssa-config-custom");

    const localApp = snapshot.applications.find((app) => app.name === "local-default");
    expect(localApp).toBeDefined();
    expect(localApp?.useBroker).toBeUndefined();
    expect(localApp?.effectiveUseBroker).toBe(false);

    const brokerOptIn = snapshot.applications.find((app) => app.name === "broker-opt-in");
    expect(brokerOptIn).toBeDefined();
    expect(brokerOptIn?.useBroker).toBe(true);
    expect(brokerOptIn?.effectiveUseBroker).toBe(true);

    const readOptIn = ConfigurationManifestReader.readApplication(manifestPath, "broker-opt-in");
    expect(readOptIn.ok).toBe(true);
    if (readOptIn.ok) {
      expect(readOptIn.value.effectiveUseBroker).toBe(true);
      expect(readOptIn.value.brokerEndpoint).toBe("nyssa-config-custom");
    }
  });

  it("configurationClientInitialize_withBypassBrokerTrue_forcesLocalModeEvenWhenBrokerEnabled", async () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    const localDir = path.join(homeDir, "local-app");
    const uniqueId = crypto.randomUUID().replace(/-/g, "");
    const unreachableEndpoint =
      process.platform === "win32"
        ? `\\\\.\\pipe\\nyssa-cfg-ts-unreachable-${uniqueId}`
        : path.join(homeDir, "missing.sock");

    writePrivateManifest(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          broker: {
            isEnabled: true,
            endpoint: unreachableEndpoint
          },
          applications: {
            "bypass-app": {
              useBroker: true,
              configurationDirectory: localDir
            }
          }
        },
        null,
        2
      )
    );

    const clientRes = await ConfigurationClient.initialize({
      applicationName: "bypass-app",
      configManifest: manifestPath,
      bypassBroker: true,
      keyring: new InMemoryKeyring()
    });
    expect(clientRes.ok).toBe(true);
    if (!clientRes.ok) return;

    const configuration = clientRes.value;
    expect((await configuration.set("mail", "host", "local.bypass.test")).ok).toBe(true);
    const getRes = await configuration.get("mail", "host");
    expect(getRes.ok).toBe(true);
    if (getRes.ok) expect(getRes.value).toBe("local.bypass.test");
    expect(fs.existsSync(path.join(localDir, "mail.json"))).toBe(true);
  });

  it("setBrokerPolicy_validatesPreservesSiblingsAndOmitsBrokerWhenDisabledWithNullEndpoint", async () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    const keyring = new InMemoryKeyring();

    const blankRes = ConfigurationManifestAdmin.setBrokerPolicy(" ", true);
    expect(blankRes.ok).toBe(false);
    if (!blankRes.ok) expect(blankRes.category).toBe("Validation");

    const badEndpointRes = ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, true, "bad\nendpoint");
    expect(badEndpointRes.ok).toBe(false);
    if (!badEndpointRes.ok) expect(badEndpointRes.category).toBe("Validation");

    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders", undefined, 4500).ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "common-smtp", "orders").ok).toBe(true);
    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          {
            name: "bws-prod",
            kind: "bitwarden-secrets",
            settings: { projectId: "proj-1" },
            secrets: { accessToken: "token-secret" }
          },
          { keyring }
        )
      ).ok
    ).toBe(true);

    const enabled = ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, true, "nyssa-config-custom");
    expect(enabled.ok).toBe(true);

    const afterEnableRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(afterEnableRes.ok).toBe(true);
    if (!afterEnableRes.ok) return;
    const afterEnable = afterEnableRes.value;
    expect(afterEnable.broker?.isEnabled).toBe(true);
    expect(afterEnable.broker?.endpoint).toBe("nyssa-config-custom");
    expect(afterEnable.applications).toHaveLength(1);
    const app = afterEnable.applications[0]!;
    expect(app.effectiveUseBroker).toBe(true);
    expect(app.lockTimeoutMs).toBe(4500);
    expect(app.sharedNamespaces).toEqual(["common-smtp"]);
    expect(Object.prototype.hasOwnProperty.call(afterEnable.namespaceRegistry, "common-smtp")).toBe(true);
    expect(afterEnable.keyVaults).toHaveLength(1);
    expect(afterEnable.keyVaults[0]?.name).toBe("bws-prod");

    // Disabling with non-null endpoint retains the broker object with endpoint.
    const disabledWithEndpoint = ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, false, "nyssa-config-custom");
    expect(disabledWithEndpoint.ok).toBe(true);
    const rawDisabled = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(rawDisabled, "broker")).toBe(true);
    const brokerJson = rawDisabled["broker"] as { isEnabled: boolean; endpoint: string };
    expect(brokerJson.isEnabled).toBe(false);
    expect(brokerJson.endpoint).toBe("nyssa-config-custom");

    // Disabling with null endpoint writes compact manifest omitting "broker".
    const compacted = ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, false, null);
    expect(compacted.ok).toBe(true);

    const afterCompactRes = ConfigurationManifestAdmin.readManifest(manifestPath);
    expect(afterCompactRes.ok).toBe(true);
    if (!afterCompactRes.ok) return;
    const afterCompact = afterCompactRes.value;
    expect(afterCompact.broker.isEnabled).toBe(false);
    expect(afterCompact.broker.endpoint).toBeUndefined();
    expect(afterCompact.applications[0]?.effectiveUseBroker).toBe(false);
    expect(afterCompact.applications[0]?.sharedNamespaces).toEqual(["common-smtp"]);
    expect(afterCompact.keyVaults[0]?.name).toBe("bws-prod");

    const rawCompacted = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(rawCompacted, "broker")).toBe(false);

    // Explicit null endpoint in JSON is preserved as null on ManifestBrokerInfo.
    writePrivateManifest(
      manifestPath,
      JSON.stringify({
        version: 1,
        broker: { isEnabled: true, endpoint: null },
        applications: { orders: { configurationDirectory: "orders" } }
      })
    );
    const nullEpSnap = ConfigurationManifestAdmin.readManifest(manifestPath).throwIfError();
    expect(nullEpSnap.broker).toEqual({ isEnabled: true, endpoint: null });
  });

  it("setApplicationBrokerOverride_validatesPreservesFieldsAndClearsOverrideWhenNull", async () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    const keyring = new InMemoryKeyring();

    const blankPathRes = ConfigurationManifestAdmin.setApplicationBrokerOverride(" ", "orders", true);
    expect(blankPathRes.ok).toBe(false);
    if (!blankPathRes.ok) expect(blankPathRes.category).toBe("Validation");

    const badAppRes = ConfigurationManifestAdmin.setApplicationBrokerOverride(manifestPath, "bad/app", true);
    expect(badAppRes.ok).toBe(false);
    if (!badAppRes.ok) expect(badAppRes.category).toBe("Validation");

    const missingRes = ConfigurationManifestAdmin.setApplicationBrokerOverride(manifestPath, "orders", true);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.category).toBe("NotFound");

    expect(ConfigurationManifestAdmin.setApplication(manifestPath, "orders", "apps/orders", 3000).ok).toBe(true);
    expect(ConfigurationManifestAdmin.shareNamespace(manifestPath, "common-smtp", "orders").ok).toBe(true);
    expect(
      (
        await ConfigurationManifestWriter.setVault(
          manifestPath,
          { name: "v1", kind: "bitwarden-secrets" },
          { keyring }
        )
      ).ok
    ).toBe(true);
    expect(ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, true).ok).toBe(true);

    // Opt out while global broker is enabled.
    const optOut = ConfigurationManifestAdmin.setApplicationBrokerOverride(manifestPath, "orders", false);
    expect(optOut.ok).toBe(true);
    const snap1 = ConfigurationManifestAdmin.readManifest(manifestPath).throwIfError();
    expect(snap1.applications).toHaveLength(1);
    const app1 = snap1.applications[0]!;
    expect(app1.useBroker).toBe(false);
    expect(app1.effectiveUseBroker).toBe(false);
    expect(app1.configurationDirectory.endsWith(path.join("apps", "orders"))).toBe(true);
    expect(app1.lockTimeoutMs).toBe(3000);
    expect(app1.sharedNamespaces).toEqual(["common-smtp"]);
    expect(snap1.keyVaults[0]?.name).toBe("v1");

    // Clear override -> inherits global broker.isEnabled == true and omits "useBroker" on disk.
    const cleared = ConfigurationManifestAdmin.setApplicationBrokerOverride(manifestPath, "orders", null);
    expect(cleared.ok).toBe(true);
    const snap2 = ConfigurationManifestAdmin.readManifest(manifestPath).throwIfError();
    const app2 = snap2.applications[0]!;
    expect(app2.useBroker).toBeUndefined();
    expect(app2.effectiveUseBroker).toBe(true);

    const rawAfterClear = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      applications: Record<string, Record<string, unknown>>;
    };
    expect(Object.prototype.hasOwnProperty.call(rawAfterClear.applications["orders"]!, "useBroker")).toBe(false);

    // Disable global broker, then opt in for this application.
    expect(ConfigurationManifestAdmin.setBrokerPolicy(manifestPath, false).ok).toBe(true);
    const optIn = ConfigurationManifestAdmin.setApplicationBrokerOverride(manifestPath, "orders", true);
    expect(optIn.ok).toBe(true);
    const snap3 = ConfigurationManifestAdmin.readManifest(manifestPath).throwIfError();
    const app3 = snap3.applications[0]!;
    expect(app3.useBroker).toBe(true);
    expect(app3.effectiveUseBroker).toBe(true);
  });

  it("checkHealth_allowsOmittedConfigurationDirectoryOnlyWhenEffectiveUseBrokerIsTrue", () => {
    const healthyManifest = ConfigurationManifestReader.defaultManifestPath(path.join(homeDir, "healthy"));
    writePrivateManifest(
      healthyManifest,
      JSON.stringify({
        version: 1,
        broker: { isEnabled: true },
        applications: {
          "broker-inherited": {},
          "broker-explicit": { useBroker: true }
        }
      })
    );

    const healthy = ConfigurationManifestAdmin.checkHealth(healthyManifest).throwIfError();
    expect(healthy.exists).toBe(true);
    expect(healthy.isPrivateFile).toBe(true);
    expect(healthy.applicationCount).toBe(2);
    expect(healthy.issues).toEqual([]);

    const perAppOptInManifest = ConfigurationManifestReader.defaultManifestPath(path.join(homeDir, "opt-in"));
    writePrivateManifest(
      perAppOptInManifest,
      JSON.stringify({
        version: 1,
        applications: {
          "broker-opt-in": { useBroker: true }
        }
      })
    );

    const optInHealth = ConfigurationManifestAdmin.checkHealth(perAppOptInManifest).throwIfError();
    expect(optInHealth.issues).toEqual([]);

    const optOutMissingDirManifest = ConfigurationManifestReader.defaultManifestPath(path.join(homeDir, "opt-out"));
    writePrivateManifest(
      optOutMissingDirManifest,
      JSON.stringify({
        version: 1,
        broker: { isEnabled: true },
        applications: {
          "opt-out-no-dir": { useBroker: false }
        }
      })
    );

    const optOutHealth = ConfigurationManifestAdmin.checkHealth(optOutMissingDirManifest).throwIfError();
    expect(optOutHealth.issues.length).toBeGreaterThan(0);
  });

  it("configurationClientInitialize_whenLocalManifestIsWritableByOthers_failsClosedWithoutFallback", async () => {
    const runtimeRoot = path.join(homeDir, "runtime");
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);
    writePrivateManifest(
      localManifest,
      JSON.stringify({
        version: 1,
        applications: {
          "local-unsafe": { configurationDirectory: "local-data" }
        }
      })
    );

    if (process.platform === "win32") {
      execFileSync("icacls.exe", [localManifest, "/grant", "*S-1-1-0:(W)"], { stdio: "ignore" });
    } else {
      fs.chmodSync(localManifest, 0o602);
    }

    const initRes = await ConfigurationClient.initialize({
      applicationName: "local-unsafe",
      runtimeRoot,
      keyring: new InMemoryKeyring()
    });

    expect(initRes.ok).toBe(false);
    if (!initRes.ok) {
      expect(initRes.category).toBe("Forbidden");
      expect(initRes.message).toContain(path.resolve(localManifest));
      expect(initRes.message.toLowerCase()).toContain("writable");
    }
    expect(fs.existsSync(path.join(path.dirname(localManifest), "local-data"))).toBe(false);
  });
});
