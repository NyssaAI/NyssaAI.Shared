// Responsibility: Use-case test PGlite embedded Postgres, live PostgreSQL, pgvector, jsonb, 1-D arrays, and SQLite backward compatibility.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DataRecordReader } from "../../src/commands/DataRecordReader.js";
import type { DbCommand } from "../../src/commands/DbCommand.js";
import type { DbNonQuery } from "../../src/commands/DbNonQuery.js";
import type { DbQuery } from "../../src/commands/DbQuery.js";
import type { ParameterBinder } from "../../src/commands/ParameterBinder.js";
import type { DbGatewayConfiguration } from "../../src/configuration/DbGatewayConfiguration.js";
import { DbGatewayClient } from "../../src/gateway/DbGatewayClient.js";
import { MigrationCatalog } from "../../src/migrations/MigrationCatalog.js";
import { MigrationReleasePin } from "../../src/migrations/MigrationReleasePin.js";
import { MigrationRunner } from "../../src/migrations/MigrationRunner.js";
import { MigrationStep } from "../../src/migrations/MigrationStep.js";
import type { DbProvider } from "../../src/providers/DbProvider.js";
import { DbProviderPglite } from "../../src/providers/DbProviderPglite.js";
import { DbProviderRegistry } from "../../src/providers/DbProviderRegistry.js";
import { DbProviderSqlite } from "../../src/providers/DbProviderSqlite.js";

interface VectorDocRow {
  readonly id: string;
  readonly embedding: Float32Array;
  readonly nullableEmbedding: Float32Array | null;
  readonly metadataJson: string | null;
  readonly tags: readonly string[];
  readonly relatedIds: readonly string[];
  readonly scores: readonly bigint[];
  readonly counts: readonly number[];
  readonly optionalTags: readonly string[] | null;
}

interface SqliteVectorRow {
  readonly id: string;
  readonly embedding: Float32Array;
  readonly nullableEmbedding: Float32Array | null;
  readonly metadataJson: string | null;
  readonly tags: readonly string[];
  readonly scores: readonly bigint[];
}

function createVectorCatalog(): MigrationCatalog {
  return MigrationCatalog.create(
    [
      MigrationStep.postgres(
        1,
        `
          CREATE EXTENSION IF NOT EXISTS vector;
          CREATE TABLE ts_uc_vector_docs (
            id UUID PRIMARY KEY,
            embedding vector(3) NOT NULL,
            nullable_embedding vector(3) NULL,
            metadata jsonb NULL,
            tags text[] NOT NULL,
            related_ids uuid[] NOT NULL,
            scores bigint[] NOT NULL,
            counts integer[] NOT NULL,
            optional_tags text[] NULL
          );
        `,
        "DROP TABLE IF EXISTS ts_uc_vector_docs;"
      )
    ],
    [new MigrationReleasePin("0.0.0", 0), new MigrationReleasePin("1.0.0", 1)]
  );
}

const insertVectorDoc = (input: {
  readonly id: string;
  readonly embedding: Float32Array | readonly number[];
  readonly nullableEmbedding: Float32Array | readonly number[] | null;
  readonly metadataJson: string | null;
  readonly tags: readonly string[];
  readonly relatedIds: readonly string[];
  readonly scores: readonly (bigint | number)[];
  readonly counts: readonly number[];
  readonly optionalTags: readonly string[] | null;
}): DbNonQuery => ({
  getSql: () => `
    INSERT INTO ts_uc_vector_docs
      (id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags)
    VALUES
      (@id, @embedding, @nullableEmbedding, @metadata, @tags, @relatedIds, @scores, @counts, @optionalTags)
  `,
  bindParameters: (binder: ParameterBinder) => {
    binder.add("@id", input.id);
    binder.addVector("@embedding", input.embedding);
    binder.addNullableVector("@nullableEmbedding", input.nullableEmbedding);
    binder.addJson("@metadata", input.metadataJson);
    binder.addStringArray("@tags", input.tags);
    binder.addGuidArray("@relatedIds", input.relatedIds);
    binder.addInt64Array("@scores", input.scores);
    binder.addInt32Array("@counts", input.counts);
    binder.addStringArray("@optionalTags", input.optionalTags);
  }
});

const getVectorDocById = (id: string): DbCommand<VectorDocRow | null> => ({
  getSql: () => `
    SELECT id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags
    FROM ts_uc_vector_docs
    WHERE id = @id
  `,
  bindParameters: (binder: ParameterBinder) => {
    binder.add("@id", id);
  },
  readResult: async (reader: DataRecordReader) => {
    if (!(await reader.next())) {
      return null;
    }
    return {
      id: reader.getGuid(0),
      embedding: reader.getVector(1),
      nullableEmbedding: reader.getNullableVector(2),
      metadataJson: reader.getNullableString(3),
      tags: reader.getStringArray(4),
      relatedIds: reader.getGuidArray(5),
      scores: reader.getInt64Array(6),
      counts: reader.getInt32Array(7),
      optionalTags: reader.getNullableStringArray(8)
    };
  }
});

const searchNearestVectorIds = (queryVector: Float32Array | readonly number[]): DbQuery<string> => ({
  getSql: () => "SELECT id FROM ts_uc_vector_docs ORDER BY embedding <=> @query, id",
  bindParameters: (binder: ParameterBinder) => {
    binder.addVector("@query", queryVector);
  },
  mapRow: (reader: DataRecordReader) => reader.getGuid(0)
});

const filterByScalarArrays = (input: {
  readonly ids: readonly string[];
  readonly firstTags: readonly string[];
  readonly firstScores: readonly bigint[];
  readonly ranks: readonly number[];
}): DbQuery<string> => ({
  getSql: () => `
    SELECT id
    FROM ts_uc_vector_docs
    WHERE id = ANY(@ids)
      AND tags[1] = ANY(@firstTags)
      AND scores[1] = ANY(@firstScores)
      AND (metadata->>'rank')::int = ANY(@ranks)
    ORDER BY id
  `,
  bindParameters: (binder: ParameterBinder) => {
    binder.addGuidArray("@ids", input.ids);
    binder.addStringArray("@firstTags", input.firstTags);
    binder.addInt64Array("@firstScores", input.firstScores);
    binder.addInt32Array("@ranks", input.ranks);
  },
  mapRow: (reader: DataRecordReader) => reader.getGuid(0)
});

async function resetVectorSchema(provider: DbProvider): Promise<void> {
  const conn = await provider.openConnection();
  try {
    await conn.executeNonQuery(
      "DROP TABLE IF EXISTS ts_uc_vector_docs; DROP TABLE IF EXISTS nyssa_dbgateway_migrations;",
      []
    );
  } finally {
    await conn.close();
  }
}

async function runVectorJsonArrayWorkflow(config: DbGatewayConfiguration): Promise<void> {
  const factory = DbProviderRegistry.registerDatabaseProviders(config);
  const provider = factory();
  try {
    await resetVectorSchema(provider);

    const migrations = new MigrationRunner(provider, createVectorCatalog());
    const upgrade = await migrations.migrate("1.0.0");
    expect(upgrade.fromNumber).toBe(0);
    expect(upgrade.toNumber).toBe(1);
    expect(upgrade.appliedCount).toBe(1);

    const gateway = new DbGatewayClient(provider, config.commandTimeoutSeconds);
    expect(gateway.databaseProvider).toBe(config.databaseProvider.trim().toLowerCase());
    expect(gateway.dialect).toBe("postgres");

    const idExact = "00000000-0000-0000-0000-000000000001";
    const idNear = "00000000-0000-0000-0000-000000000002";
    const idOrthogonal = "00000000-0000-0000-0000-000000000003";
    const relatedA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const relatedB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

    await gateway.execute(
      insertVectorDoc({
        id: idExact,
        embedding: new Float32Array([1.0, 0.0, 0.0]),
        nullableEmbedding: null,
        metadataJson: '{"title":"exact","rank":1}',
        tags: ["alpha", "vector"],
        relatedIds: [relatedA, relatedB],
        scores: [100n, 9000000000n],
        counts: [1, 2, 3],
        optionalTags: null
      })
    );

    await gateway.execute(
      insertVectorDoc({
        id: idNear,
        embedding: [0.75, 0.5, 0.0],
        nullableEmbedding: [0.25, -0.5, 1.0],
        metadataJson: '{"title":"near","rank":2}',
        tags: ["beta", "jsonb"],
        relatedIds: [relatedB],
        scores: [200n],
        counts: [4, 5],
        optionalTags: ["opt"]
      })
    );

    await gateway.execute(
      insertVectorDoc({
        id: idOrthogonal,
        embedding: [0.0, 1.0, 0.0],
        nullableEmbedding: null,
        metadataJson: null,
        tags: ["gamma"],
        relatedIds: [],
        scores: [],
        counts: [],
        optionalTags: null
      })
    );

    const loadedExact = await gateway.executeCommand(getVectorDocById(idExact));
    expect(loadedExact).not.toBeNull();
    expect(loadedExact!.embedding).toEqual(new Float32Array([1.0, 0.0, 0.0]));
    expect(loadedExact!.nullableEmbedding).toBeNull();
    expect(loadedExact!.metadataJson).not.toBeNull();
    expect(JSON.parse(loadedExact!.metadataJson!)).toEqual({ title: "exact", rank: 1 });
    expect(loadedExact!.tags).toEqual(["alpha", "vector"]);
    expect(loadedExact!.relatedIds).toEqual([relatedA, relatedB]);
    expect(loadedExact!.scores).toEqual([100n, 9000000000n]);
    expect(loadedExact!.counts).toEqual([1, 2, 3]);
    expect(loadedExact!.optionalTags).toBeNull();

    const loadedNear = await gateway.executeCommand(getVectorDocById(idNear));
    expect(loadedNear).not.toBeNull();
    expect(loadedNear!.nullableEmbedding).toEqual(new Float32Array([0.25, -0.5, 1.0]));
    expect(loadedNear!.optionalTags).toEqual(["opt"]);

    const loadedOrthogonal = await gateway.executeCommand(getVectorDocById(idOrthogonal));
    expect(loadedOrthogonal).not.toBeNull();
    expect(loadedOrthogonal!.metadataJson).toBeNull();
    expect(loadedOrthogonal!.relatedIds).toEqual([]);
    expect(loadedOrthogonal!.scores).toEqual([]);
    expect(loadedOrthogonal!.counts).toEqual([]);

    const orderedIds = await gateway.query(searchNearestVectorIds([1.0, 0.0, 0.0]));
    expect(orderedIds).toEqual([idExact, idNear, idOrthogonal]);

    const filteredIds = await gateway.query(
      filterByScalarArrays({
        ids: [idExact, idNear, idOrthogonal],
        firstTags: ["alpha", "gamma"],
        firstScores: [100n],
        ranks: [1]
      })
    );
    expect(filteredIds).toEqual([idExact]);

    const downgrade = await migrations.migrate("0.0.0");
    expect(downgrade.fromNumber).toBe(1);
    expect(downgrade.toNumber).toBe(0);
    expect(downgrade.appliedCount).toBe(1);
  } finally {
    await resetVectorSchema(provider).catch(() => {});
    await provider.dispose();
  }
}

const postgresConnString =
  process.env["NYSSAAI_DBGATEWAY_POSTGRES"] ??
  process.env["NYSSAAI_REPOSITORY_POSTGRES"];

describe("DbGatewayPgliteAndVector Use Cases", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-pglite-vector-uc-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("pgliteEmbeddedMemory_migratesVectorAndRoundTripsVectorsJsonbArraysAndCosineDistance", async () => {
    await runVectorJsonArrayWorkflow({
      databaseProvider: "pglite",
      connectionString: "memory://",
      commandTimeoutSeconds: 15
    });
  });

  it("pgliteDirectoryStorage_persistsVectorSchemaAndDataAcrossProviderRestarts", async () => {
    const pgDataDir = path.join(tempDir, "pgdata");
    const config: DbGatewayConfiguration = {
      databaseProvider: "pglite",
      connectionString: pgDataDir,
      commandTimeoutSeconds: 15
    };

    const docId = "dddddddd-dddd-dddd-dddd-dddddddddddd";

    const firstProvider = DbProviderPglite.prepare(config)();
    try {
      const migrations = new MigrationRunner(firstProvider, createVectorCatalog());
      const report = await migrations.migrate("1.0.0");
      expect(report.appliedCount).toBe(1);

      const gateway = new DbGatewayClient(firstProvider, 15);
      await gateway.execute(
        insertVectorDoc({
          id: docId,
          embedding: [0.125, -0.5, 1.0],
          nullableEmbedding: null,
          metadataJson: '{"provider":"pglite"}',
          tags: ["persisted"],
          relatedIds: [docId],
          scores: [42n],
          counts: [7],
          optionalTags: null
        })
      );
    } finally {
      await firstProvider.dispose();
    }

    const secondProvider = DbProviderPglite.prepare(config)();
    try {
      const gateway = new DbGatewayClient(secondProvider, 15);
      const loaded = await gateway.executeCommand(getVectorDocById(docId));
      expect(loaded).not.toBeNull();
      expect(loaded!.embedding).toEqual(new Float32Array([0.125, -0.5, 1.0]));
      expect(JSON.parse(loaded!.metadataJson!)).toEqual({ provider: "pglite" });
      expect(loaded!.tags).toEqual(["persisted"]);
      expect(loaded!.scores).toEqual([42n]);
      expect(loaded!.counts).toEqual([7]);
    } finally {
      await secondProvider.dispose();
    }
  });

  it.skipIf(!postgresConnString)(
    "livePostgres_migratesVectorAndRoundTripsVectorsJsonbArraysAndCosineDistance",
    async () => {
      await runVectorJsonArrayWorkflow({
        databaseProvider: "postgresql",
        connectionString: postgresConnString!,
        commandTimeoutSeconds: 15
      });
    }
  );

  it("sqliteBackwardCompatibility_roundTripsVectorsJsonAndScalarArrays", async () => {
    const dbPath = path.join(tempDir, "sqlite_vectors.db");
    const sqliteCatalog = MigrationCatalog.create(
      [
        MigrationStep.universal(
          1,
          "CREATE TABLE tutorial_sqlite_vectors (id TEXT PRIMARY KEY, embedding BLOB NOT NULL, nullable_embedding BLOB NULL, metadata TEXT NULL, tags TEXT NOT NULL, scores TEXT NOT NULL);",
          "DROP TABLE tutorial_sqlite_vectors;"
        )
      ],
      [new MigrationReleasePin("0.0.0", 0), new MigrationReleasePin("1.0.0", 1)]
    );

    const provider = DbProviderSqlite.prepare({
      databaseProvider: "sqlite",
      connectionString: `Data Source=${dbPath}`,
      commandTimeoutSeconds: 10
    })();

    try {
      const migrations = new MigrationRunner(provider, sqliteCatalog);
      await migrations.migrate("1.0.0");

      const gateway = new DbGatewayClient(provider, 10);
      expect(gateway.databaseProvider).toBe("sqlite");
      expect(gateway.dialect).toBe("sqlite");

      const insertSqliteRow = (row: {
        readonly id: string;
        readonly embedding: Float32Array | readonly number[];
        readonly nullableEmbedding: Float32Array | readonly number[] | null;
        readonly metadataJson: string | null;
        readonly tags: readonly string[];
        readonly scores: readonly bigint[];
      }): DbNonQuery => ({
        getSql: () =>
          "INSERT INTO tutorial_sqlite_vectors (id, embedding, nullable_embedding, metadata, tags, scores) VALUES (@id, @embedding, @nullableEmbedding, @metadata, @tags, @scores)",
        bindParameters: (binder: ParameterBinder) => {
          binder.add("@id", row.id);
          binder.addVector("@embedding", row.embedding);
          binder.addNullableVector("@nullableEmbedding", row.nullableEmbedding);
          binder.addJson("@metadata", row.metadataJson);
          binder.addStringArray("@tags", row.tags);
          binder.addInt64Array("@scores", row.scores);
        }
      });

      const getSqliteRow = (id: string): DbCommand<SqliteVectorRow | null> => ({
        getSql: () =>
          "SELECT id, embedding, nullable_embedding, metadata, tags, scores FROM tutorial_sqlite_vectors WHERE id = @id",
        bindParameters: (binder: ParameterBinder) => {
          binder.add("@id", id);
        },
        readResult: async (reader: DataRecordReader) => {
          if (!(await reader.next())) {
            return null;
          }
          return {
            id: reader.getGuid(0),
            embedding: reader.getVector(1),
            nullableEmbedding: reader.getNullableVector(2),
            metadataJson: reader.getNullableString(3),
            tags: reader.getStringArray(4),
            scores: reader.getInt64Array(5)
          };
        }
      });

      const firstId = "10000000-0000-0000-0000-000000000001";
      const secondId = "20000000-0000-0000-0000-000000000002";

      await gateway.execute(
        insertSqliteRow({
          id: firstId,
          embedding: new Float32Array([0.125, -0.5, 1.0]),
          nullableEmbedding: null,
          metadataJson: '{"engine":"sqlite","count":3}',
          tags: ["compat", "sqlite"],
          scores: [10n, 9000000000n]
        })
      );

      await gateway.execute(
        insertSqliteRow({
          id: secondId,
          embedding: [0.25, 0.5, -0.25],
          nullableEmbedding: [0.5, -0.25, 0.75],
          metadataJson: null,
          tags: [],
          scores: []
        })
      );

      const first = await gateway.executeCommand(getSqliteRow(firstId));
      expect(first).not.toBeNull();
      expect(first!.id).toBe(firstId);
      expect(first!.embedding).toEqual(new Float32Array([0.125, -0.5, 1.0]));
      expect(first!.nullableEmbedding).toBeNull();
      expect(first!.metadataJson).not.toBeNull();
      expect(JSON.parse(first!.metadataJson!)).toEqual({ engine: "sqlite", count: 3 });
      expect(first!.tags).toEqual(["compat", "sqlite"]);
      expect(first!.scores).toEqual([10n, 9000000000n]);

      const second = await gateway.executeCommand(getSqliteRow(secondId));
      expect(second).not.toBeNull();
      expect(second!.embedding).toEqual(new Float32Array([0.25, 0.5, -0.25]));
      expect(second!.nullableEmbedding).toEqual(new Float32Array([0.5, -0.25, 0.75]));
      expect(second!.metadataJson).toBeNull();
      expect(second!.tags).toEqual([]);
      expect(second!.scores).toEqual([]);
    } finally {
      await provider.dispose();
    }
  });
});
