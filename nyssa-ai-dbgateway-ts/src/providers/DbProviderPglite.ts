// Responsibility: Provide Pglite embedded PostgreSQL and wire-protocol connections with pgvector support.
// Public interface:
// `-- DbProviderPglite
//     +-- databaseProvider
//     +-- dialect
//     +-- dispose()
//     +-- openConnection(signal)
//     `-- prepare(settings)

import fs from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { DbDialect } from "../DbDialect.js";
import type { DbProvider } from "./DbProvider.js";
import type { DbConnectionAdapter } from "./DbConnectionAdapter.js";
import { PgliteConnectionAdapter } from "./PgliteConnectionAdapter.js";
import { PostgresConnectionAdapter } from "./PostgresConnectionAdapter.js";
import { parsePgliteTarget } from "./parsePgliteTarget.js";
import {
  type DbGatewayConfiguration,
  validateDbGatewayConfiguration
} from "../configuration/DbGatewayConfiguration.js";

export class DbProviderPglite {
  public readonly databaseProvider = "pglite";
  public readonly dialect: DbDialect = "postgres";
  private readonly target:
    | { readonly kind: "embedded"; readonly dataDir: string }
    | { readonly kind: "wire"; readonly poolConfig: pg.PoolConfig };
  private pglite: PGlite | null = null;
  private pgliteInit: Promise<PGlite> | null = null;
  private pool: pg.Pool | null = null;
  private embeddedLocked = false;
  private readonly lockWaiters: {
    readonly resolve: () => void;
    readonly reject: (reason: unknown) => void;
    readonly cleanup: () => void;
  }[] = [];
  private isDisposed = false;
  private disposePromise: Promise<void> | null = null;

  private constructor(
    target:
      | { readonly kind: "embedded"; readonly dataDir: string }
      | { readonly kind: "wire"; readonly poolConfig: pg.PoolConfig }
  ) {
    this.target = target;
  }

  public static prepare(settings: DbGatewayConfiguration): () => DbProvider {
    validateDbGatewayConfiguration(settings);
    const target = parsePgliteTarget(settings.connectionString);
    return () => new DbProviderPglite(target);
  }

  public async openConnection(signal?: AbortSignal): Promise<DbConnectionAdapter> {
    if (this.isDisposed) {
      throw new Error("DbProviderPglite is disposed.");
    }
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Connection opening was aborted.");
    }

    if (this.target.kind === "wire") {
      return this.openWireConnection(this.target.poolConfig, signal);
    }
    return this.openEmbeddedConnection(this.target.dataDir, signal);
  }

  public async dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }
    this.isDisposed = true;
    this.rejectAllLockWaiters(new Error("DbProviderPglite is disposed."));

    this.disposePromise = (async () => {
      if (this.pgliteInit) {
        try {
          const initialized = await this.pgliteInit;
          if (!this.pglite) {
            this.pglite = initialized;
          }
        } catch {
          // Ignore failed initialization during disposal
        } finally {
          this.pgliteInit = null;
        }
      }

      if (this.pglite) {
        const current = this.pglite;
        this.pglite = null;
        if (!current.closed) {
          await current.close();
        }
      }

      if (this.pool) {
        const currentPool = this.pool;
        this.pool = null;
        await currentPool.end();
      }
    })();

    return this.disposePromise;
  }

  private async openWireConnection(
    poolConfig: pg.PoolConfig,
    signal?: AbortSignal
  ): Promise<DbConnectionAdapter> {
    if (!this.pool) {
      this.pool = new pg.Pool(poolConfig);
    }
    const client = await this.pool.connect();
    if (this.isDisposed) {
      client.release();
      throw new Error("DbProviderPglite is disposed.");
    }
    if (signal?.aborted) {
      client.release();
      throw signal.reason ?? new Error("Connection opening was aborted.");
    }
    return new PostgresConnectionAdapter(client);
  }

  private async openEmbeddedConnection(
    dataDir: string,
    signal?: AbortSignal
  ): Promise<DbConnectionAdapter> {
    await this.acquireEmbeddedLock(signal);
    try {
      if (this.isDisposed) {
        throw new Error("DbProviderPglite is disposed.");
      }
      if (signal?.aborted) {
        throw signal.reason ?? new Error("Connection opening was aborted.");
      }
      const instance = await this.ensureEmbeddedInstance(dataDir);
      if (this.isDisposed) {
        throw new Error("DbProviderPglite is disposed.");
      }
      if (signal?.aborted) {
        throw signal.reason ?? new Error("Connection opening was aborted.");
      }
      return new PgliteConnectionAdapter(instance, () => this.releaseEmbeddedLock());
    } catch (error) {
      this.releaseEmbeddedLock();
      throw error;
    }
  }

  private async ensureEmbeddedInstance(dataDir: string): Promise<PGlite> {
    if (this.pglite && !this.pglite.closed) {
      return this.pglite;
    }
    if (!this.pgliteInit) {
      this.pgliteInit = (async () => {
        if (dataDir !== "memory://") {
          fs.mkdirSync(dataDir, { recursive: true });
        }
        const instance = new PGlite(dataDir, { extensions: { vector } });
        await instance.waitReady;
        if (this.isDisposed) {
          await instance.close();
          throw new Error("DbProviderPglite is disposed.");
        }
        this.pglite = instance;
        return instance;
      })();
    }
    try {
      return await this.pgliteInit;
    } finally {
      this.pgliteInit = null;
    }
  }

  private acquireEmbeddedLock(signal?: AbortSignal): Promise<void> {
    if (!this.embeddedLocked) {
      this.embeddedLocked = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.lockWaiters.indexOf(waiter);
        if (index !== -1) {
          this.lockWaiters.splice(index, 1);
        }
        waiter.cleanup();
        reject(signal?.reason ?? new Error("Connection opening was aborted."));
      };
      const waiter = {
        resolve: () => {
          waiter.cleanup();
          resolve();
        },
        reject: (reason: unknown) => {
          waiter.cleanup();
          reject(reason);
        },
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort);
        }
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.lockWaiters.push(waiter);
    });
  }

  private releaseEmbeddedLock(): void {
    const next = this.lockWaiters.shift();
    if (next) {
      if (this.isDisposed) {
        next.reject(new Error("DbProviderPglite is disposed."));
        this.rejectAllLockWaiters(new Error("DbProviderPglite is disposed."));
        this.embeddedLocked = false;
        return;
      }
      next.resolve();
      return;
    }
    this.embeddedLocked = false;
  }

  private rejectAllLockWaiters(reason: Error): void {
    while (this.lockWaiters.length > 0) {
      const waiter = this.lockWaiters.shift()!;
      waiter.reject(reason);
    }
  }
}
