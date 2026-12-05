// Responsibility: Unit test MigrationStep.postgres validation, SHA-256 fingerprinting, and SQLite fail-fast guards.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { MigrationCatalog } from "../../src/migrations/MigrationCatalog.js";
import { MigrationReleasePin } from "../../src/migrations/MigrationReleasePin.js";
import { MigrationRunner } from "../../src/migrations/MigrationRunner.js";
import { MigrationStep } from "../../src/migrations/MigrationStep.js";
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

function computeExpectedFingerprint(number: number, upSql: string, downSql?: string): string {
  const downLength = downSql !== undefined && downSql !== null ? downSql.length : -1;
  const downPart = downSql ?? "";
  const payload = `${number}:${upSql.length}:${upSql}:${downLength}:${downPart}`;
  return crypto.createHash("sha256").update(Buffer.from(payload, "utf8")).digest("hex").toLowerCase();
}

function readSqliteTableNames(dbPath: string): string[] {
  if (!fs.existsSync(dbPath)) {
    return [];
  }
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { readonly name: string }[];
    return rows.map((r) => r.name);
  } finally {
    db.close();
  }
}

describe("MigrationStep.postgres", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-pg-migrations-unit-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("postgres_validStepAndFingerprint_computesExactCrossLanguageSha256", () => {
    const up1 = "CREATE TABLE embeddings (id UUID PRIMARY KEY, vec vector(3) NOT NULL)";
    const down1 = "DROP TABLE embeddings";
    const up2 = "CREATE INDEX embeddings_idx ON embeddings (id)";

    const step1 = MigrationStep.postgres(1, up1, down1, 45);
    const step2 = MigrationStep.postgres(2, up2);

    const catalog = MigrationCatalog.create(
      [step1, step2],
      [new MigrationReleasePin("1.0.0", 1), new MigrationReleasePin("2.0.0", 2)]
    );

    expect(catalog.steps.length).toBe(2);
    expect(step1.isPostgresOnly).toBe(true);
    expect(step1.number).toBe(1);
    expect(step1.postgresUpSql).toBe(up1);
    expect(step1.postgresDownSql).toBe(down1);
    expect(step1.commandTimeoutSeconds).toBe(45);

    expect(step2.isPostgresOnly).toBe(true);
    expect(step2.number).toBe(2);
    expect(step2.postgresUpSql).toBe(up2);
    expect(step2.postgresDownSql).toBeUndefined();
    expect(step2.commandTimeoutSeconds).toBeUndefined();

    expect(MigrationCatalog.fingerprint(step1, "postgres")).toBe(computeExpectedFingerprint(1, up1, down1));
    expect(MigrationCatalog.fingerprint(step2, "postgres")).toBe(computeExpectedFingerprint(2, up2));
    expect(MigrationCatalog.fingerprint(step1, "postgres")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("postgres_sqliteSqlGetters_throwWhenCalledOnPostgresOnlyStep", () => {
    const step = MigrationStep.postgres(
      1,
      "CREATE TABLE embeddings (id UUID PRIMARY KEY, vec vector(3))",
      "DROP TABLE embeddings"
    );

    expect(() => step.getUpSql("sqlite")).toThrow();
    expect(() => step.getDownSql("sqlite")).toThrow();
  });

  it("postgres_blankOrNonTransactionalUpSql_throwsError", () => {
    const invalidUpSqls = [
      "",
      "   ",
      "BEGIN; CREATE TABLE items (id INT); COMMIT;",
      "SET search_path TO public;",
      "-- comment only"
    ];

    for (const invalidUpSql of invalidUpSqls) {
      expectValidationError(() => {
        const step = MigrationStep.postgres(1, invalidUpSql);
        MigrationCatalog.create([step], [new MigrationReleasePin("1.0.0", 1)]);
      });
    }
  });

  it("postgres_nonTransactionalDownSqlOrNegativeTimeout_throwsError", () => {
    expectValidationError(() => {
      const step = MigrationStep.postgres(
        1,
        "CREATE TABLE items (id UUID PRIMARY KEY)",
        "ROLLBACK;"
      );
      MigrationCatalog.create([step], [new MigrationReleasePin("1.0.0", 1)]);
    });

    expectValidationError(() => {
      const step = MigrationStep.postgres(
        1,
        "CREATE TABLE items (id UUID PRIMARY KEY)",
        undefined,
        -1
      );
      MigrationCatalog.create([step], [new MigrationReleasePin("1.0.0", 1)]);
    });
  });

  it("migrate_catalogWithPostgresStepRunAgainstSqlite_failsFastBeforeAnyDdl", async () => {
    for (const targetRelease of ["2.0.0", "1.0.0"]) {
      const dbPath = path.join(tempDir, `guard-${targetRelease}.db`);
      const catalog = MigrationCatalog.create(
        [
          MigrationStep.universal(
            1,
            "CREATE TABLE guard_check (id INTEGER PRIMARY KEY)",
            "DROP TABLE guard_check"
          ),
          MigrationStep.postgres(
            2,
            "CREATE TABLE pg_vectors (id UUID PRIMARY KEY, vec vector(3))",
            "DROP TABLE pg_vectors"
          )
        ],
        [new MigrationReleasePin("1.0.0", 1), new MigrationReleasePin("2.0.0", 2)]
      );

      const factory = DbProviderSqlite.prepare({
        databaseProvider: "sqlite",
        connectionString: `Data Source=${dbPath}`,
        commandTimeoutSeconds: 10
      });
      const provider = factory();
      try {
        const runner = new MigrationRunner(provider, catalog);
        await expect(runner.migrate(targetRelease)).rejects.toThrow();
        await expect(runner.migrateUp()).rejects.toThrow();
        await expect(runner.migrateTo(1)).rejects.toThrow();
      } finally {
        await provider.dispose();
      }

      expect(readSqliteTableNames(dbPath)).toEqual([]);
    }
  });

  it("migrate_singlePostgresStepRunAgainstSqlite_failsFastBeforeCreatingHistoryTable", async () => {
    const dbPath = path.join(tempDir, "single-pg-guard.db");
    const catalog = MigrationCatalog.create(
      [MigrationStep.postgres(1, "CREATE TABLE pg_only (id UUID PRIMARY KEY)")],
      [new MigrationReleasePin("1.0.0", 1)]
    );

    const factory = DbProviderSqlite.prepare({
      databaseProvider: "sqlite",
      connectionString: `Data Source=${dbPath}`,
      commandTimeoutSeconds: 10
    });
    const provider = factory();
    try {
      const runner = new MigrationRunner(provider, catalog);
      await expect(runner.migrate("1.0.0")).rejects.toThrow();
    } finally {
      await provider.dispose();
    }

    expect(readSqliteTableNames(dbPath)).toEqual([]);
  });
});
