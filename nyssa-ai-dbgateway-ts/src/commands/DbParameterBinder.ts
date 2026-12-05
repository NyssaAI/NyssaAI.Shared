// Responsibility: Store named command parameters and produce dialect-coerced bindings.
// Public interface:
// `-- DbParameterBinder
//     +-- add(name, value)
//     +-- addGuidArray(name, values)
//     +-- addInt32Array(name, values)
//     +-- addInt64Array(name, values)
//     +-- addJson(name, json)
//     +-- addNull(name)
//     +-- addNullableVector(name, values)
//     +-- addStringArray(name, values)
//     +-- addVector(name, values)
//     +-- clear()
//     +-- count
//     +-- get(name)
//     +-- has(name)
//     +-- names
//     +-- normalizeName(name)
//     +-- toPostgresParameters(sql)
//     `-- toSqliteParameters()

import { DbParameterEncoding } from "./DbParameterEncoding.js";
import { rewriteSqlParameters } from "./rewriteSqlParameters.js";

export class DbParameterBinder {
  private readonly parameters = new Map<string, unknown>();
  private readonly typedKinds = new Map<
    string,
    "vector" | "json" | "stringArray" | "guidArray" | "int64Array" | "int32Array"
  >();

  public get count(): number {
    return this.parameters.size;
  }

  public get names(): readonly string[] {
    return Array.from(this.parameters.keys());
  }

  public add(name: string, value: unknown): void {
    const normalized = DbParameterBinder.normalizeName(name);
    this.typedKinds.delete(normalized);
    this.parameters.set(normalized, value);
  }

  public addNull(name: string): void {
    const normalized = DbParameterBinder.normalizeName(name);
    this.typedKinds.delete(normalized);
    this.parameters.set(normalized, null);
  }

  public addVector(name: string, values: Float32Array | readonly number[]): void {
    const normalized = DbParameterBinder.normalizeName(name);
    const validated = DbParameterEncoding.validateVector(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "vector");
  }

  public addNullableVector(name: string, values: Float32Array | readonly number[] | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (values === null || values === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "vector");
      return;
    }
    const validated = DbParameterEncoding.validateVector(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "vector");
  }

  public addJson(name: string, json: string | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (json === null || json === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "json");
      return;
    }
    const validated = DbParameterEncoding.validateJson(json);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "json");
  }

  public addStringArray(name: string, values: readonly string[] | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (values === null || values === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "stringArray");
      return;
    }
    const validated = DbParameterEncoding.validateStringArray(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "stringArray");
  }

  public addGuidArray(name: string, values: readonly string[] | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (values === null || values === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "guidArray");
      return;
    }
    const validated = DbParameterEncoding.validateGuidArray(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "guidArray");
  }

  public addInt64Array(name: string, values: readonly (bigint | number)[] | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (values === null || values === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "int64Array");
      return;
    }
    const validated = DbParameterEncoding.validateInt64Array(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "int64Array");
  }

  public addInt32Array(name: string, values: readonly number[] | null): void {
    const normalized = DbParameterBinder.normalizeName(name);
    if (values === null || values === undefined) {
      this.parameters.set(normalized, null);
      this.typedKinds.set(normalized, "int32Array");
      return;
    }
    const validated = DbParameterEncoding.validateInt32Array(values);
    this.parameters.set(normalized, validated);
    this.typedKinds.set(normalized, "int32Array");
  }

  public get(name: string): unknown {
    const normalized = DbParameterBinder.normalizeName(name);
    return this.parameters.get(normalized);
  }

  public has(name: string): boolean {
    const normalized = DbParameterBinder.normalizeName(name);
    return this.parameters.has(normalized);
  }

  public clear(): void {
    this.parameters.clear();
    this.typedKinds.clear();
  }

  public toSqliteParameters(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of this.parameters) {
      const kind = this.typedKinds.get(key);
      const coerced = DbParameterBinder.coerceSqliteValue(value, kind);
      result[key] = coerced;
      result[`@${key}`] = coerced;
    }
    return result;
  }

  public toPostgresParameters(
    sql: string
  ): { readonly sql: string; readonly positionalValues: readonly unknown[] } {
    return rewriteSqlParameters(sql, (name: string) => {
      const normalized = DbParameterBinder.normalizeName(name);
      if (!this.parameters.has(normalized)) {
        throw new Error(`Missing required parameter: @${name}`);
      }
      const kind = this.typedKinds.get(normalized);
      return DbParameterBinder.coercePostgresValue(this.parameters.get(normalized), kind);
    });
  }

  public static normalizeName(name: string): string {
    if (!name || typeof name !== "string") {
      throw new Error("Parameter name must be a non-empty string.");
    }
    const trimmed = name.trim();
    if (!trimmed || trimmed === "@") {
      throw new Error("Parameter name cannot be empty or only '@'.");
    }
    return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
  }

  private static coerceSqliteValue(
    value: unknown,
    kind: "vector" | "json" | "stringArray" | "guidArray" | "int64Array" | "int32Array" | undefined
  ): unknown {
    if (value === null || value === undefined) {
      return null;
    }
    if (kind === "vector") {
      return DbParameterEncoding.toLittleEndianFloat32Buffer(value as Float32Array | readonly number[]);
    }
    if (kind === "json") {
      return value as string;
    }
    if (kind === "int64Array") {
      return DbParameterEncoding.formatInt64JsonArray(value as readonly bigint[]);
    }
    if (kind === "stringArray" || kind === "guidArray" || kind === "int32Array") {
      return JSON.stringify(value);
    }
    if (typeof value === "boolean") {
      return value ? 1 : 0;
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (value instanceof Uint8Array) {
      return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    if (typeof value === "bigint" || typeof value === "number" || typeof value === "string") {
      return value;
    }
    return String(value);
  }

  private static coercePostgresValue(
    value: unknown,
    kind: "vector" | "json" | "stringArray" | "guidArray" | "int64Array" | "int32Array" | undefined
  ): unknown {
    if (value === null || value === undefined) {
      return null;
    }
    if (kind === "vector") {
      return DbParameterEncoding.formatPgVector(value as Float32Array | readonly number[]);
    }
    if (kind === "json") {
      return value as string;
    }
    if (kind === "stringArray" || kind === "guidArray") {
      return [...(value as readonly string[])];
    }
    if (kind === "int64Array") {
      return [...(value as readonly bigint[])];
    }
    if (kind === "int32Array") {
      return [...(value as readonly number[])];
    }
    if (value instanceof Uint8Array && !(value instanceof Buffer)) {
      return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    return value;
  }
}
