// Responsibility: Validate and dialect-encode vector, JSON, and 1-D scalar array parameter values.
// Public interface:
// `-- DbParameterEncoding
//     +-- formatInt64JsonArray(values)
//     +-- formatPgVector(values)
//     +-- toLittleEndianFloat32Buffer(values)
//     +-- validateGuidArray(values)
//     +-- validateInt32Array(values)
//     +-- validateInt64Array(values)
//     +-- validateJson(json)
//     +-- validateStringArray(values)
//     `-- validateVector(values)

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

export class DbParameterEncoding {
  public static validateVector(values: Float32Array | readonly number[]): Float32Array | readonly number[] {
    const isFloat32 = values instanceof Float32Array;
    if (!values || (!isFloat32 && !Array.isArray(values)) || values.length === 0) {
      throw new Error("Vector values cannot be empty.");
    }
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
        throw new Error("Vector values must be finite floating-point numbers.");
      }
    }
    return isFloat32 ? new Float32Array(values) : [...values];
  }

  public static formatPgVector(values: Float32Array | readonly number[]): string {
    const parts: string[] = new Array<string>(values.length);
    for (let i = 0; i < values.length; i++) {
      parts[i] = String(values[i]);
    }
    return `[${parts.join(",")}]`;
  }

  public static toLittleEndianFloat32Buffer(values: Float32Array | readonly number[]): Buffer {
    const buffer = Buffer.allocUnsafe(values.length * 4);
    for (let i = 0; i < values.length; i++) {
      buffer.writeFloatLE(values[i]!, i * 4);
    }
    return buffer;
  }

  public static validateJson(json: string): string {
    if (typeof json !== "string" || !json.trim()) {
      throw new Error("JSON payload cannot be blank.");
    }
    JSON.parse(json);
    return json;
  }

  public static validateStringArray(values: readonly string[]): string[] {
    if (!Array.isArray(values)) {
      throw new TypeError("String array values must be an array.");
    }
    for (let i = 0; i < values.length; i++) {
      if (typeof values[i] !== "string") {
        throw new TypeError("String array elements must be strings.");
      }
    }
    return [...values];
  }

  public static validateGuidArray(values: readonly string[]): string[] {
    if (!Array.isArray(values)) {
      throw new TypeError("GUID array values must be an array.");
    }
    const result: string[] = new Array<string>(values.length);
    for (let i = 0; i < values.length; i++) {
      result[i] = DbParameterEncoding.normalizeGuid(values[i]);
    }
    return result;
  }

  public static validateInt64Array(values: readonly (bigint | number)[]): bigint[] {
    if (!Array.isArray(values)) {
      throw new TypeError("Int64 array values must be an array.");
    }
    const result: bigint[] = new Array<bigint>(values.length);
    for (let i = 0; i < values.length; i++) {
      const item = values[i];
      let big: bigint;
      if (typeof item === "bigint") {
        big = item;
      } else if (typeof item === "number" && Number.isInteger(item)) {
        big = BigInt(item);
      } else {
        throw new TypeError("Int64 array elements must be integer numbers or bigints.");
      }
      if (big < INT64_MIN || big > INT64_MAX) {
        throw new RangeError("Int64 array element is outside 64-bit integer range.");
      }
      result[i] = big;
    }
    return result;
  }

  public static validateInt32Array(values: readonly number[]): number[] {
    if (!Array.isArray(values)) {
      throw new TypeError("Int32 array values must be an array.");
    }
    for (let i = 0; i < values.length; i++) {
      const item = values[i];
      if (typeof item !== "number" || !Number.isInteger(item) || item < INT32_MIN || item > INT32_MAX) {
        throw new RangeError("Int32 array elements must be 32-bit integers.");
      }
    }
    return [...values];
  }

  public static formatInt64JsonArray(values: readonly bigint[]): string {
    return `[${values.map((v) => v.toString()).join(",")}]`;
  }

  private static normalizeGuid(value: unknown): string {
    if (typeof value !== "string") {
      throw new TypeError("GUID array elements must be strings.");
    }
    const trimmed = value.trim().toLowerCase();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)) {
      return trimmed;
    }
    if (/^[0-9a-f]{32}$/.test(trimmed)) {
      return `${trimmed.slice(0, 8)}-${trimmed.slice(8, 12)}-${trimmed.slice(12, 16)}-${trimmed.slice(16, 20)}-${trimmed.slice(20, 32)}`;
    }
    throw new TypeError(`Invalid GUID value: "${value}".`);
  }
}
