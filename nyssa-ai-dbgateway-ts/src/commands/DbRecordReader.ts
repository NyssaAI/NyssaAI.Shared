// Responsibility: Provide dialect-normalized column reading across SQLite and PostgreSQL records.
// Public interface:
// `-- DbRecordReader
//     +-- columnNames
//     +-- fieldCount
//     +-- getBoolean(ordinalOrName)
//     +-- getBytes(ordinalOrName)
//     +-- getDateTimeOffset(ordinalOrName)
//     +-- getDecimal(ordinalOrName)
//     +-- getDouble(ordinalOrName)
//     +-- getGuid(ordinalOrName)
//     +-- getGuidArray(ordinalOrName)
//     +-- getInt32(ordinalOrName)
//     +-- getInt32Array(ordinalOrName)
//     +-- getInt64(ordinalOrName)
//     +-- getInt64Array(ordinalOrName)
//     +-- getNullableBoolean(ordinalOrName)
//     +-- getNullableBytes(ordinalOrName)
//     +-- getNullableDateTimeOffset(ordinalOrName)
//     +-- getNullableDecimal(ordinalOrName)
//     +-- getNullableDouble(ordinalOrName)
//     +-- getNullableGuid(ordinalOrName)
//     +-- getNullableGuidArray(ordinalOrName)
//     +-- getNullableInt32(ordinalOrName)
//     +-- getNullableInt32Array(ordinalOrName)
//     +-- getNullableInt64(ordinalOrName)
//     +-- getNullableInt64Array(ordinalOrName)
//     +-- getNullableString(ordinalOrName)
//     +-- getNullableStringArray(ordinalOrName)
//     +-- getNullableVector(ordinalOrName)
//     +-- getString(ordinalOrName)
//     +-- getStringArray(ordinalOrName)
//     +-- getValue(ordinalOrName)
//     +-- getVector(ordinalOrName)
//     +-- isNull(ordinalOrName)
//     +-- new(rows, columnNames)
//     `-- next(signal)

import { DbRecordValueCoercion } from "./DbRecordValueCoercion.js";

export class DbRecordReader {
  private readonly rows: readonly (Record<string, unknown> | readonly unknown[])[];
  private readonly columns: readonly string[];
  private readonly lowerColumnMap: Map<string, number>;
  private currentIndex = -1;

  public constructor(
    rows: readonly (Record<string, unknown> | readonly unknown[])[],
    columnNames?: readonly string[]
  ) {
    this.rows = rows;
    if (columnNames && columnNames.length > 0) {
      this.columns = columnNames;
    } else if (rows.length > 0 && rows[0] && !Array.isArray(rows[0])) {
      this.columns = Object.keys(rows[0]);
    } else {
      this.columns = [];
    }
    this.lowerColumnMap = new Map();
    for (let i = 0; i < this.columns.length; i++) {
      const col = this.columns[i];
      if (col) {
        this.lowerColumnMap.set(col.toLowerCase(), i);
      }
    }
  }

  public get fieldCount(): number {
    return this.columns.length;
  }

  public get columnNames(): readonly string[] {
    return this.columns;
  }

  public async next(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Reading was aborted.");
    }
    this.currentIndex++;
    return this.currentIndex < this.rows.length;
  }

  public isNull(ordinalOrName: number | string): boolean {
    const val = this.getValue(ordinalOrName);
    return val === null || val === undefined;
  }

  public getValue(ordinalOrName: number | string): unknown {
    if (this.currentIndex < 0 || this.currentIndex >= this.rows.length) {
      throw new Error("Reader is not positioned on a valid record. Call next() first.");
    }
    const row = this.rows[this.currentIndex]!;
    if (typeof ordinalOrName === "number") {
      if (ordinalOrName < 0 || ordinalOrName >= this.columns.length) {
        throw new RangeError(`Column index ${ordinalOrName} is out of bounds (0..${this.columns.length - 1}).`);
      }
      if (Array.isArray(row)) {
        return row[ordinalOrName];
      }
      const colName = this.columns[ordinalOrName]!;
      return (row as Record<string, unknown>)[colName];
    }
    const lowerName = ordinalOrName.toLowerCase();
    const ordinal = this.lowerColumnMap.get(lowerName);
    if (ordinal !== undefined) {
      if (Array.isArray(row)) {
        return row[ordinal];
      }
      const actualName = this.columns[ordinal]!;
      return (row as Record<string, unknown>)[actualName];
    }
    if (!Array.isArray(row) && ordinalOrName in (row as Record<string, unknown>)) {
      return (row as Record<string, unknown>)[ordinalOrName];
    }
    throw new Error(`Column "${ordinalOrName}" does not exist in the record.`);
  }

  public getString(ordinalOrName: number | string): string {
    return DbRecordValueCoercion.formatString(this.requireNonNull(ordinalOrName));
  }

  public getNullableString(ordinalOrName: number | string): string | null {
    return this.isNull(ordinalOrName) ? null : this.getString(ordinalOrName);
  }

  public getInt32(ordinalOrName: number | string): number {
    return DbRecordValueCoercion.parseInt32(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableInt32(ordinalOrName: number | string): number | null {
    return this.isNull(ordinalOrName) ? null : this.getInt32(ordinalOrName);
  }

  public getInt64(ordinalOrName: number | string): bigint {
    return DbRecordValueCoercion.parseInt64(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableInt64(ordinalOrName: number | string): bigint | null {
    return this.isNull(ordinalOrName) ? null : this.getInt64(ordinalOrName);
  }

  public getDouble(ordinalOrName: number | string): number {
    return DbRecordValueCoercion.parseDouble(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableDouble(ordinalOrName: number | string): number | null {
    return this.isNull(ordinalOrName) ? null : this.getDouble(ordinalOrName);
  }

  public getDecimal(ordinalOrName: number | string): string {
    const val = this.requireNonNull(ordinalOrName);
    return typeof val === "string" ? val : String(val);
  }

  public getNullableDecimal(ordinalOrName: number | string): string | null {
    return this.isNull(ordinalOrName) ? null : this.getDecimal(ordinalOrName);
  }

  public getBoolean(ordinalOrName: number | string): boolean {
    return DbRecordValueCoercion.parseBoolean(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableBoolean(ordinalOrName: number | string): boolean | null {
    return this.isNull(ordinalOrName) ? null : this.getBoolean(ordinalOrName);
  }

  public getGuid(ordinalOrName: number | string): string {
    return DbRecordValueCoercion.parseGuid(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableGuid(ordinalOrName: number | string): string | null {
    return this.isNull(ordinalOrName) ? null : this.getGuid(ordinalOrName);
  }

  public getDateTimeOffset(ordinalOrName: number | string): Date {
    return DbRecordValueCoercion.parseDateTimeOffset(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableDateTimeOffset(ordinalOrName: number | string): Date | null {
    return this.isNull(ordinalOrName) ? null : this.getDateTimeOffset(ordinalOrName);
  }

  public getBytes(ordinalOrName: number | string): Uint8Array {
    const val = this.requireNonNull(ordinalOrName);
    if (val instanceof Uint8Array) {
      return val;
    }
    throw new TypeError(`Column ${ordinalOrName} is not a byte array.`);
  }

  public getNullableBytes(ordinalOrName: number | string): Uint8Array | null {
    return this.isNull(ordinalOrName) ? null : this.getBytes(ordinalOrName);
  }

  public getVector(ordinalOrName: number | string): Float32Array {
    return DbRecordValueCoercion.parseVector(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableVector(ordinalOrName: number | string): Float32Array | null {
    return this.isNull(ordinalOrName) ? null : this.getVector(ordinalOrName);
  }

  public getStringArray(ordinalOrName: number | string): string[] {
    return DbRecordValueCoercion.parseStringArray(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableStringArray(ordinalOrName: number | string): string[] | null {
    return this.isNull(ordinalOrName) ? null : this.getStringArray(ordinalOrName);
  }

  public getGuidArray(ordinalOrName: number | string): string[] {
    return DbRecordValueCoercion.parseGuidArray(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableGuidArray(ordinalOrName: number | string): string[] | null {
    return this.isNull(ordinalOrName) ? null : this.getGuidArray(ordinalOrName);
  }

  public getInt64Array(ordinalOrName: number | string): bigint[] {
    return DbRecordValueCoercion.parseInt64Array(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableInt64Array(ordinalOrName: number | string): bigint[] | null {
    return this.isNull(ordinalOrName) ? null : this.getInt64Array(ordinalOrName);
  }

  public getInt32Array(ordinalOrName: number | string): number[] {
    return DbRecordValueCoercion.parseInt32Array(this.requireNonNull(ordinalOrName), ordinalOrName);
  }

  public getNullableInt32Array(ordinalOrName: number | string): number[] | null {
    return this.isNull(ordinalOrName) ? null : this.getInt32Array(ordinalOrName);
  }

  private requireNonNull(ordinalOrName: number | string): unknown {
    const val = this.getValue(ordinalOrName);
    if (val === null || val === undefined) {
      throw new Error(`Column ${ordinalOrName} is null.`);
    }
    return val;
  }
}
