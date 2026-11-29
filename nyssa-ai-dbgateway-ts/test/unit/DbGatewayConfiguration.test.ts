// Responsibility: Unit test configuration validation and connection string password redaction.
// Public interface:
// (none)

import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { configureNyssaLogging } from "@nyssa-ai/logging";
import {
  type DbGatewayConfiguration,
  validateDbGatewayConfiguration
} from "../../src/configuration/DbGatewayConfiguration.js";
import { emitGatewayLog } from "../../src/logging/emitGatewayLog.js";
import { redactConnectionString } from "../../src/logging/redactConnectionString.js";

describe("DbGatewayConfiguration", () => {
  it("validateDbGatewayConfiguration_validSettings_passesWithoutError", () => {
    const valid: DbGatewayConfiguration = {
      databaseProvider: "sqlite",
      connectionString: "Data Source=:memory:",
      commandTimeoutSeconds: 30
    };
    expect(() => validateDbGatewayConfiguration(valid)).not.toThrow();
  });

  it("validateDbGatewayConfiguration_invalidSettings_throwsDescriptiveErrors", () => {
    expect(() =>
      validateDbGatewayConfiguration({
        databaseProvider: "",
        connectionString: "Data Source=:memory:",
        commandTimeoutSeconds: 30
      })
    ).toThrow();

    expect(() =>
      validateDbGatewayConfiguration({
        databaseProvider: "sqlite",
        connectionString: "",
        commandTimeoutSeconds: 30
      })
    ).toThrow();

    expect(() =>
      validateDbGatewayConfiguration({
        databaseProvider: "sqlite",
        connectionString: "Data Source=:memory:",
        commandTimeoutSeconds: -5
      })
    ).toThrow();
  });

  it("redactConnectionString_passwordsInKeyValueAndUri_redactsSafely", () => {
    const kv = "Host=127.0.0.1;Port=5432;Database=test;Username=admin;Password=Secret123!;Pooling=False";
    const redactedKv = redactConnectionString(kv);
    expect(redactedKv).toContain("Password=***");
    expect(redactedKv).not.toContain("Secret123!");

    const uri = "postgresql://myuser:SuperSecretPassword@127.0.0.1:5432/mydb?sslmode=disable";
    const redactedUri = redactConnectionString(uri);
    expect(redactedUri).toContain("://myuser:***@127.0.0.1:5432");
    expect(redactedUri).not.toContain("SuperSecretPassword");
  });

  it("emitGatewayLog_withoutInjectedLogger_redactsErrorSecretsAndWritesToNyssaLogging", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-dbgateway-log-"));
    const logPath = path.join(tempDir, "gateway.json");
    const logging = configureNyssaLogging({
      filePath: logPath,
      stderr: false,
      minimumLevel: "Information",
      packageLevels: {
        nyssa_ai_dbgateway: "Debug"
      }
    });

    try {
      emitGatewayLog("debug", "gateway.query", { elapsedMs: 4, outcome: "success" });
      emitGatewayLog(
        "error",
        "gateway.execute",
        { elapsedMs: 12, outcome: "failure" },
        new Error("Connect failed for postgresql://admin:CanarySecret99@db.internal:5432/app")
      );
    } finally {
      logging.dispose();
    }

    try {
      const content = fs.readFileSync(logPath, "utf8");
      expect(content).not.toContain("CanarySecret99");
      const lines = content
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as { readonly Module: string; readonly Operation: string; readonly Exception: string | null });
      expect(lines).toHaveLength(2);
      expect(lines[0]?.Module).toBe("nyssa_ai_dbgateway");
      expect(lines[0]?.Operation).toBe("gateway.query");
      expect(lines[1]?.Operation).toBe("gateway.execute");
      expect(lines[1]?.Exception).toContain("://admin:***@db.internal:5432/app");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
