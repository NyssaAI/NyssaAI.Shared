// Responsibility: Unit test DbProviderPglite preparation, registry wiring, disposal guards, and SQLite backward compatibility.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DbGatewayConfiguration } from "../../src/configuration/DbGatewayConfiguration.js";
import { DbGatewayClient } from "../../src/gateway/DbGatewayClient.js";
import { MigrationCatalog } from "../../src/migrations/MigrationCatalog.js";
import { MigrationReleasePin } from "../../src/migrations/MigrationReleasePin.js";
import { MigrationRunner } from "../../src/migrations/MigrationRunner.js";
import { MigrationStep } from "../../src/migrations/MigrationStep.js";
import { DbProviderPglite } from "../../src/providers/DbProviderPglite.js";
import { DbProviderRegistry } from "../../src/providers/DbProviderRegistry.js";
import { DbProviderSqlite } from "../../src/providers/DbProviderSqlite.js";

function expectValidationError(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).not.toBe("NotImplemented");
}

describe("DbProviderPglite", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-dbgateway-pglite-unit-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("dbProviderPglite_prepare_acceptsMemoryDirectoryAndUriConnectionStrings", async () => {
    const validConnectionStrings = [
      "memory://",
      ":memory:",
      path.join(tempDir, "pgdata"),
      `pglite://${path.join(tempDir, "pglite-uri-dir")}`,
      "pglite://memory://",
      "postgres://postgres:postgres@127.0.0.1:55439/nyssa_test",
      "postgresql://localhost:5432/nyssa_test?sslmode=disable"
    ];

    for (const connectionString of validConnectionStrings) {
      const factory = DbProviderPglite.prepare({
        databaseProvider: "pglite",
        connectionString,
        commandTimeoutSeconds: 15
      });

      expect(typeof factory).toBe("function");
      const provider = factory();
      try {
        expect(provider.databaseProvider).toBe("pglite");
        expect(provider.dialect).toBe("postgres");
      } finally {
        await provider.dispose();
      }
    }
  });

  it("dbProviderPglite_prepare_rejectsBlankOrInvalidConnectionStrings", () => {
    const invalidConnectionStrings = [
      "",
      "   ",
      "\t\n",
      "pglite://",
      "postgres://",
      "postgresql://",
      "http://127.0.0.1:5432/nyssa_test",
      "sqlite://local.db"
    ];

    for (const invalidConnectionString of invalidConnectionStrings) {
      expectValidationError(() =>
        DbProviderPglite.prepare({
          databaseProvider: "pglite",
          connectionString: invalidConnectionString,
          commandTimeoutSeconds: 15
        })
      );
    }

    expectValidationError(() => DbProviderPglite.prepare(null as unknown as DbGatewayConfiguration));
    expectValidationError(() =>
      DbProviderPglite.prepare({
        databaseProvider: "pglite",
        connectionString: "memory://",
        commandTimeoutSeconds: -1
      })
    );
  });

  it("dbProviderRegistry_pgliteProvider_registersGatewayProviderAndMigrations", async () => {
    const cases = [
      { providerName: "  PGLITE  ", connectionString: "memory://" },
      { providerName: "pglite", connectionString: "postgres://postgres:postgres@127.0.0.1:55439/nyssa_test" }
    ];

    for (const testCase of cases) {
      const settings: DbGatewayConfiguration = {
        databaseProvider: testCase.providerName,
        connectionString: testCase.connectionString,
        commandTimeoutSeconds: 15
      };

      const factory = DbProviderRegistry.registerDatabaseProviders(settings);
      const provider = factory();
      try {
        expect(provider.databaseProvider).toBe("pglite");
        expect(provider.dialect).toBe("postgres");

        const gateway = DbGatewayClient.create(settings);
        expect(gateway.databaseProvider).toBe("pglite");
        expect(gateway.dialect).toBe("postgres");

        const catalog = MigrationCatalog.create(
          [MigrationStep.postgres(1, "CREATE TABLE pglite_check (id UUID PRIMARY KEY);")],
          [new MigrationReleasePin("1.0.0", 1)]
        );
        const runner = new MigrationRunner(provider, catalog);
        expect(runner).toBeDefined();
      } finally {
        await provider.dispose();
      }
    }
  });

  it("dbProviderRegistry_pgliteWithBlankOrInvalidConnectionString_throwsError", async () => {
    const validProvider = DbProviderRegistry.registerDatabaseProviders({
      databaseProvider: "pglite",
      connectionString: "memory://",
      commandTimeoutSeconds: 15
    })();
    await validProvider.dispose();

    const invalidStrings = ["", "   ", "postgres://", "pglite://", "http://127.0.0.1:5432/nyssa_test"];

    for (const invalidConnectionString of invalidStrings) {
      expect(() =>
        DbProviderRegistry.registerDatabaseProviders({
          databaseProvider: "pglite",
          connectionString: invalidConnectionString,
          commandTimeoutSeconds: 15
        })
      ).toThrow();
    }
  });

  it("dbProviderPglite_dispose_rejectsSubsequentOpenConnection", async () => {
    const factory = DbProviderPglite.prepare({
      databaseProvider: "pglite",
      connectionString: "memory://",
      commandTimeoutSeconds: 15
    });
    const provider = factory();

    await provider.dispose();
    await provider.dispose();

    await expect(provider.openConnection()).rejects.toThrow();
  });

  it("dbProviderSqlite_backwardCompatibility_remainsFunctional", async () => {
    const dbPath = path.join(tempDir, "compat.db");
    const settings: DbGatewayConfiguration = {
      databaseProvider: "sqlite",
      connectionString: `Data Source=${dbPath}`,
      commandTimeoutSeconds: 10
    };

    const factory = DbProviderSqlite.prepare(settings);
    const provider = factory();
    try {
      expect(provider.databaseProvider).toBe("sqlite");
      expect(provider.dialect).toBe("sqlite");

      const conn = await provider.openConnection();
      await conn.close();

      const gateway = DbGatewayClient.create(settings);
      expect(gateway.databaseProvider).toBe("sqlite");
      expect(gateway.dialect).toBe("sqlite");

      await gateway.execute("CREATE TABLE compat_items (val TEXT NOT NULL);");
      await gateway.execute("INSERT INTO compat_items (val) VALUES (@val);", { val: "backward-compatible" });
      const loaded = await gateway.scalar<string>("SELECT val FROM compat_items LIMIT 1;");
      expect(loaded).toBe("backward-compatible");
    } finally {
      await provider.dispose();
    }
  });
});
