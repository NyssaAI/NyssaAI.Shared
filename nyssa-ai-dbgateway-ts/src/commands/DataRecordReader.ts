// Responsibility: Provide dialect-normalized column reading across SQLite and PostgreSQL records.
// Public interface:
// `-- DataRecordReader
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
//     `-- next(signal)

export interface DataRecordReader {
  readonly fieldCount: number;
  readonly columnNames: readonly string[];
  next(signal?: AbortSignal): Promise<boolean>;
  isNull(ordinalOrName: number | string): boolean;
  getString(ordinalOrName: number | string): string;
  getNullableString(ordinalOrName: number | string): string | null;
  getInt32(ordinalOrName: number | string): number;
  getNullableInt32(ordinalOrName: number | string): number | null;
  getInt64(ordinalOrName: number | string): bigint;
  getNullableInt64(ordinalOrName: number | string): bigint | null;
  getDouble(ordinalOrName: number | string): number;
  getNullableDouble(ordinalOrName: number | string): number | null;
  getDecimal(ordinalOrName: number | string): string;
  getNullableDecimal(ordinalOrName: number | string): string | null;
  getBoolean(ordinalOrName: number | string): boolean;
  getNullableBoolean(ordinalOrName: number | string): boolean | null;
  getGuid(ordinalOrName: number | string): string;
  getNullableGuid(ordinalOrName: number | string): string | null;
  getDateTimeOffset(ordinalOrName: number | string): Date;
  getNullableDateTimeOffset(ordinalOrName: number | string): Date | null;
  getBytes(ordinalOrName: number | string): Uint8Array;
  getNullableBytes(ordinalOrName: number | string): Uint8Array | null;
  getVector(ordinalOrName: number | string): Float32Array;
  getNullableVector(ordinalOrName: number | string): Float32Array | null;
  getStringArray(ordinalOrName: number | string): string[];
  getNullableStringArray(ordinalOrName: number | string): string[] | null;
  getGuidArray(ordinalOrName: number | string): string[];
  getNullableGuidArray(ordinalOrName: number | string): string[] | null;
  getInt64Array(ordinalOrName: number | string): bigint[];
  getNullableInt64Array(ordinalOrName: number | string): bigint[] | null;
  getInt32Array(ordinalOrName: number | string): number[];
  getNullableInt32Array(ordinalOrName: number | string): number[] | null;
  getValue(ordinalOrName: number | string): unknown;
}
