import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { configureNyssaLogging } from "@nyssa-ai/logging";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { InMemoryKeyring } from "../../src/keyring/InMemoryKeyring.js";

describe("ConfigurationClient Public Use-Case Workflow", () => {
  let tempDir: string;
  let manifestPath: string;
  let configDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-client-test-"));
    manifestPath = path.join(tempDir, "config-manifest.json");
    configDir = path.join(tempDir, "config");
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("configurationClient_endToEndWorkflow_persistsAndRetrievesSettings", async () => {
    const keyring = new InMemoryKeyring();
    const logPath = path.join(tempDir, "logs", "workflow.json");
    const logging = configureNyssaLogging({
      filePath: logPath,
      stderr: false,
      minimumLevel: "Information"
    });

    try {
      // Arrange: Initialize client with custom manifest and config directories
      const clientRes = await ConfigurationClient.initialize({
        applicationName: "Cool-CLI",
        configManifest: manifestPath,
        configDirectory: configDir,
        keyring
      });

      expect(clientRes.ok).toBe(true);
      if (!clientRes.ok) return;
      const client = clientRes.value;

      // Act 1: Set plain string
      const setHostRes = await client.set("mail", "host", "smtp.office365.com");
      expect(setHostRes.ok).toBe(true);

      // Act 2: Set encrypted password (sealed using AES-256-GCM)
      const setPassRes = await client.set("mail", "password", "SuperSecretP@ss!", {
        encrypted: true,
        provider: "aesLocal"
      });
      expect(setPassRes.ok).toBe(true);

      // Act 3: Set complex object
      interface MailOptions {
        port: number;
        useSsl: boolean;
      }
      const setObjRes = await client.setAs<MailOptions>("mail", "options", {
        port: 587,
        useSsl: true
      });
      expect(setObjRes.ok).toBe(true);

      // Assert: Read back across a fresh client instance simulating a restart
      const freshClientRes = await ConfigurationClient.initialize({
        applicationName: "Cool-CLI",
        configManifest: manifestPath,
        keyring
      });
      expect(freshClientRes.ok).toBe(true);
      if (!freshClientRes.ok) return;
      const freshClient = freshClientRes.value;

      const hostRes = await freshClient.get("mail", "host");
      expect(hostRes.ok).toBe(true);
      if (hostRes.ok) expect(hostRes.value).toBe("smtp.office365.com");

      const passRes = await freshClient.get("mail", "password");
      expect(passRes.ok).toBe(true);
      if (passRes.ok) expect(passRes.value).toBe("SuperSecretP@ss!");

      const objRes = await freshClient.getAs<MailOptions>("mail", "options");
      expect(objRes.ok).toBe(true);
      if (objRes.ok) {
        expect(objRes.value.port).toBe(587);
        expect(objRes.value.useSsl).toBe(true);
      }
    } finally {
      logging.dispose();
    }

    // Verify operational logs emitted without secrets
    const serialized = fs.readFileSync(logPath, "utf8");
    expect(serialized).not.toContain("SuperSecretP@ss!");
    expect(serialized).toContain("configuration.set.completed");
    expect(serialized).toContain("configuration.get.completed");
  });

  it("configurationClient_withoutInjectedLogger_emitsToDefaultNyssaLoggingPipeline", async () => {
    const keyring = new InMemoryKeyring();
    const logPath = path.join(tempDir, "logs", "config.json");
    const logging = configureNyssaLogging({
      filePath: logPath,
      stderr: false,
      minimumLevel: "Debug"
    });

    try {
      const clientRes = await ConfigurationClient.initialize({
        applicationName: "Cool-CLI",
        configManifest: manifestPath,
        configDirectory: configDir,
        keyring
      });
      expect(clientRes.ok).toBe(true);
      if (!clientRes.ok) return;

      const setRes = await clientRes.value.set("mail", "host", "smtp.office365.com");
      expect(setRes.ok).toBe(true);

      const getRes = await clientRes.value.get("mail", "host");
      expect(getRes.ok).toBe(true);
    } finally {
      logging.dispose();
    }

    expect(fs.existsSync(logPath)).toBe(true);
    const lines = fs
      .readFileSync(logPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map(
        (l) =>
          JSON.parse(l) as {
            readonly Module: string;
            readonly Operation: string;
            readonly AdditionalFields?: { readonly version?: string };
          }
      );

    expect(lines.some((r) => r.Module === "nyssa_ai_configuration" && r.Operation === "set")).toBe(true);
    expect(lines.some((r) => r.Module === "nyssa_ai_configuration" && r.Operation === "get")).toBe(true);
    expect(lines.some((r) => r.Module === "nyssa_ai_configuration.store" && r.Operation === "store.get")).toBe(true);
    expect(
      lines.some(
        (r) =>
          r.Module === "nyssa_ai_configuration" &&
          r.Operation === "set" &&
          r.AdditionalFields?.version === "0.12.0"
      )
    ).toBe(true);
  });
});
