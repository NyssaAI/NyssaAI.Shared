// Responsibility: Provide PGlite embedded PostgreSQL connection execution adapter.
// Public interface:
// `-- PgliteConnectionAdapter
//     +-- beginTransaction(signal)
//     +-- close()
//     +-- commit(signal)
//     +-- dialect
//     +-- executeNonQuery(sql, params, _timeoutSeconds, signal)
//     +-- executeQuery(sql, params, _timeoutSeconds, signal)
//     +-- new(db, onClose)
//     `-- rollback(signal)

import type { PGlite } from "@electric-sql/pglite";
import type { DbDialect } from "../DbDialect.js";
import { DbRecordReader } from "../commands/DbRecordReader.js";

export class PgliteConnectionAdapter {
  public readonly dialect: DbDialect = "postgres";
  private db: PGlite | null;
  private readonly onClose: (() => void) | undefined;

  public constructor(db: PGlite, onClose?: () => void) {
    this.db = db;
    this.onClose = onClose;
  }

  public async executeNonQuery(
    sql: string,
    params: unknown,
    _timeoutSeconds?: number,
    signal?: AbortSignal
  ): Promise<number> {
    this.ensureOpen();
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted.");
    }
    const values = Array.isArray(params) ? [...params] : [];
    if (values.length === 0) {
      const results = await this.db!.exec(sql);
      return results.reduce((sum, item) => sum + (item.affectedRows ?? item.rowCount ?? 0), 0);
    }
    const result = await this.db!.query(sql, values);
    return result.affectedRows ?? result.rowCount ?? 0;
  }

  public async executeQuery(
    sql: string,
    params: unknown,
    _timeoutSeconds?: number,
    signal?: AbortSignal
  ): Promise<DbRecordReader> {
    this.ensureOpen();
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted.");
    }
    const values = Array.isArray(params) ? [...params] : [];
    const result = await this.db!.query<Record<string, unknown>>(sql, values);
    const columns = result.fields.map((field) => field.name);
    return new DbRecordReader(result.rows, columns);
  }

  public async beginTransaction(signal?: AbortSignal): Promise<void> {
    this.ensureOpen();
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted.");
    }
    await this.db!.query("BEGIN");
  }

  public async commit(signal?: AbortSignal): Promise<void> {
    this.ensureOpen();
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted.");
    }
    await this.db!.query("COMMIT");
  }

  public async rollback(signal?: AbortSignal): Promise<void> {
    this.ensureOpen();
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted.");
    }
    await this.db!.query("ROLLBACK");
  }

  public async close(): Promise<void> {
    if (this.db) {
      this.db = null;
      this.onClose?.();
    }
  }

  private ensureOpen(): void {
    if (!this.db || this.db.closed) {
      throw new Error("PGlite connection is closed or disposed.");
    }
  }
}
