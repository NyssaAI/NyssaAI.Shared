// Responsibility: Coerce SQLite and PostgreSQL record column values into normalized TypeScript types.
// Public interface:
// `-- DbRecordValueCoercion
//     +-- formatString(val)
//     +-- parseBoolean(val, ordinalOrName)
//     +-- parseDateTimeOffset(val, ordinalOrName)
//     +-- parseDouble(val, ordinalOrName)
//     +-- parseGuid(val, ordinalOrName)
//     +-- parseGuidArray(val, ordinalOrName)
//     +-- parseInt32(val, ordinalOrName)
//     +-- parseInt32Array(val, ordinalOrName)
//     +-- parseInt64(val, _ordinalOrName)
//     +-- parseInt64Array(val, ordinalOrName)
//     +-- parseStringArray(val, ordinalOrName)
//     `-- parseVector(val, ordinalOrName)

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

export class DbRecordValueCoercion {
  public static formatString(val: unknown): string {
    if (typeof val === "object" && val !== null && !(val instanceof Date) && !(val instanceof Uint8Array)) {
      return JSON.stringify(val, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item));
    }
    return String(val);
  }

  public static parseInt32(val: unknown, ordinalOrName: number | string): number {
    let num: number;
    if (typeof val === "number") {
      num = Math.trunc(val);
    } else if (typeof val === "bigint") {
      num = Number(val);
    } else if (typeof val === "boolean") {
      num = val ? 1 : 0;
    } else {
      num = parseInt(String(val), 10);
    }
    if (isNaN(num) || num < INT32_MIN || num > INT32_MAX) {
      throw new RangeError(`Column ${ordinalOrName} value ${String(val)} is outside 32-bit integer range.`);
    }
    return num;
  }

  public static parseInt64(val: unknown, _ordinalOrName: number | string): bigint {
    if (typeof val === "bigint") {
      return val;
    }
    if (typeof val === "number") {
      return BigInt(Math.trunc(val));
    }
    if (typeof val === "boolean") {
      return val ? 1n : 0n;
    }
    return BigInt(String(val));
  }

  public static parseDouble(val: unknown, ordinalOrName: number | string): number {
    if (typeof val === "number") {
      return val;
    }
    const num = parseFloat(String(val));
    if (isNaN(num)) {
      throw new TypeError(`Column ${ordinalOrName} value ${String(val)} cannot be coerced to Double.`);
    }
    return num;
  }

  public static parseBoolean(val: unknown, ordinalOrName: number | string): boolean {
    if (typeof val === "boolean") {
      return val;
    }
    if (typeof val === "number" || typeof val === "bigint") {
      return val !== 0 && val !== 0n;
    }
    if (typeof val === "string") {
      const lower = val.trim().toLowerCase();
      if (lower === "true" || lower === "1" || lower === "t") {
        return true;
      }
      if (lower === "false" || lower === "0" || lower === "f") {
        return false;
      }
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to Boolean.`);
  }

  public static parseGuid(val: unknown, ordinalOrName: number | string): string {
    if (typeof val === "string") {
      const trimmed = val.trim().toLowerCase();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)) {
        return trimmed;
      }
      if (/^[0-9a-f]{32}$/.test(trimmed)) {
        return `${trimmed.slice(0, 8)}-${trimmed.slice(8, 12)}-${trimmed.slice(12, 16)}-${trimmed.slice(16, 20)}-${trimmed.slice(20, 32)}`;
      }
    }
    if (val instanceof Uint8Array && val.length === 16) {
      const hex = Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("hex").toLowerCase();
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to Guid.`);
  }

  public static parseDateTimeOffset(val: unknown, ordinalOrName: number | string): Date {
    if (val instanceof Date) {
      return new Date(val.getTime());
    }
    if (typeof val === "string") {
      const parsed = new Date(val);
      if (!isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    if (typeof val === "number" || typeof val === "bigint") {
      const num = Number(val);
      const ms = num < 10000000000 ? num * 1000 : num;
      return new Date(ms);
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to DateTimeOffset.`);
  }

  public static parseVector(val: unknown, ordinalOrName: number | string): Float32Array {
    if (val instanceof Float32Array) {
      if (val.length === 0) {
        throw new TypeError(`Column ${ordinalOrName} vector cannot be empty.`);
      }
      for (let i = 0; i < val.length; i++) {
        if (!Number.isFinite(val[i])) {
          throw new TypeError(`Column ${ordinalOrName} vector contains non-finite values.`);
        }
      }
      return new Float32Array(val);
    }
    if (val instanceof Uint8Array) {
      return DbRecordValueCoercion.parseLittleEndianVector(val, ordinalOrName);
    }
    if (Array.isArray(val)) {
      if (val.length === 0) {
        throw new TypeError(`Column ${ordinalOrName} vector cannot be empty.`);
      }
      const out = new Float32Array(val.length);
      for (let i = 0; i < val.length; i++) {
        const num = val[i];
        if (typeof num !== "number" || !Number.isFinite(num) || !Number.isFinite(Math.fround(num))) {
          throw new TypeError(`Column ${ordinalOrName} vector contains invalid values.`);
        }
        out[i] = num;
      }
      return out;
    }
    if (typeof val === "string") {
      return DbRecordValueCoercion.parsePgVectorString(val, ordinalOrName);
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to vector.`);
  }

  public static parseStringArray(val: unknown, ordinalOrName: number | string): string[] {
    const items = DbRecordValueCoercion.resolveArrayPayload(val, ordinalOrName);
    const out: string[] = new Array<string>(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (typeof item !== "string") {
        throw new TypeError(`Column ${ordinalOrName} array element is not a string.`);
      }
      out[i] = item;
    }
    return out;
  }

  public static parseGuidArray(val: unknown, ordinalOrName: number | string): string[] {
    const items = DbRecordValueCoercion.resolveArrayPayload(val, ordinalOrName);
    const out: string[] = new Array<string>(items.length);
    for (let i = 0; i < items.length; i++) {
      out[i] = DbRecordValueCoercion.parseGuid(items[i], ordinalOrName);
    }
    return out;
  }

  public static parseInt64Array(val: unknown, ordinalOrName: number | string): bigint[] {
    if (Array.isArray(val)) {
      return val.map((item) => DbRecordValueCoercion.coerceInt64Element(item, ordinalOrName));
    }
    if (typeof val === "string") {
      return DbRecordValueCoercion.parseInt64JsonArray(val, ordinalOrName);
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to bigint[].`);
  }

  public static parseInt32Array(val: unknown, ordinalOrName: number | string): number[] {
    if (Array.isArray(val)) {
      return val.map((item) => DbRecordValueCoercion.coerceNativeInt32Element(item, ordinalOrName));
    }
    if (typeof val === "string") {
      const items = DbRecordValueCoercion.parseJsonArray(val, ordinalOrName);
      return items.map((item) => {
        if (typeof item !== "number" || !Number.isInteger(item) || item < INT32_MIN || item > INT32_MAX) {
          throw new TypeError(`Column ${ordinalOrName} JSON array element is not a 32-bit integer.`);
        }
        return item;
      });
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to number[].`);
  }

  private static parseLittleEndianVector(bytes: Uint8Array, ordinalOrName: number | string): Float32Array {
    if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) {
      throw new TypeError(`Column ${ordinalOrName} cannot be coerced to vector.`);
    }
    const count = bytes.byteLength / 4;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const value = view.getFloat32(i * 4, true);
      if (!Number.isFinite(value)) {
        throw new TypeError(`Column ${ordinalOrName} vector contains non-finite values.`);
      }
      out[i] = value;
    }
    return out;
  }

  private static parsePgVectorString(text: string, ordinalOrName: number | string): Float32Array {
    const trimmed = text.trim();
    if (trimmed.length < 3 || !trimmed.startsWith("[") || !trimmed.endsWith("]")) {
      throw new TypeError(`Column ${ordinalOrName} cannot be coerced to vector.`);
    }
    const body = trimmed.slice(1, -1).trim();
    if (!body) {
      throw new TypeError(`Column ${ordinalOrName} vector cannot be empty.`);
    }
    const parts = body.split(",");
    const out = new Float32Array(parts.length);
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i]!.trim();
      if (!token) {
        throw new TypeError(`Column ${ordinalOrName} cannot be coerced to vector.`);
      }
      const parsed = Number(token);
      if (!Number.isFinite(parsed) || !Number.isFinite(Math.fround(parsed))) {
        throw new TypeError(`Column ${ordinalOrName} cannot be coerced to vector.`);
      }
      out[i] = parsed;
    }
    return out;
  }

  private static resolveArrayPayload(val: unknown, ordinalOrName: number | string): readonly unknown[] {
    if (Array.isArray(val)) {
      return val;
    }
    if (typeof val === "string") {
      return DbRecordValueCoercion.parseJsonArray(val, ordinalOrName);
    }
    throw new TypeError(`Column ${ordinalOrName} cannot be coerced to array.`);
  }

  private static parseJsonArray(json: string, ordinalOrName: number | string): readonly unknown[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new TypeError(`Column ${ordinalOrName} contains invalid JSON array data.`);
    }
    if (!Array.isArray(parsed)) {
      throw new TypeError(`Column ${ordinalOrName} JSON payload is not an array.`);
    }
    return parsed;
  }

  private static parseInt64JsonArray(json: string, ordinalOrName: number | string): bigint[] {
    const trimmed = json.trim();
    if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
      throw new TypeError(`Column ${ordinalOrName} JSON payload is not an array.`);
    }
    const body = trimmed.slice(1, -1).trim();
    if (!body) {
      return [];
    }
    const parts = body.split(",");
    const out: bigint[] = new Array<bigint>(parts.length);
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i]!.trim();
      if (!/^-?(?:0|[1-9]\d*)$/.test(token)) {
        throw new TypeError(`Column ${ordinalOrName} JSON array element is not a 64-bit integer.`);
      }
      const big = BigInt(token);
      if (big < INT64_MIN || big > INT64_MAX) {
        throw new RangeError(`Column ${ordinalOrName} element is outside 64-bit integer range.`);
      }
      out[i] = big;
    }
    return out;
  }

  private static coerceInt64Element(item: unknown, ordinalOrName: number | string): bigint {
    let big: bigint;
    if (typeof item === "bigint") {
      big = item;
    } else if (typeof item === "number" && Number.isInteger(item)) {
      big = BigInt(item);
    } else if (typeof item === "string" && /^-?\d+$/.test(item.trim())) {
      big = BigInt(item.trim());
    } else {
      throw new TypeError(`Column ${ordinalOrName} array element is not a 64-bit integer.`);
    }
    if (big < INT64_MIN || big > INT64_MAX) {
      throw new RangeError(`Column ${ordinalOrName} element is outside 64-bit integer range.`);
    }
    return big;
  }

  private static coerceNativeInt32Element(item: unknown, ordinalOrName: number | string): number {
    let num: number;
    if (typeof item === "number" && Number.isInteger(item)) {
      num = item;
    } else if (typeof item === "bigint") {
      num = Number(item);
    } else if (typeof item === "string" && /^-?\d+$/.test(item.trim())) {
      num = Number(item.trim());
    } else {
      throw new TypeError(`Column ${ordinalOrName} array element is not a 32-bit integer.`);
    }
    if (!Number.isInteger(num) || num < INT32_MIN || num > INT32_MAX) {
      throw new RangeError(`Column ${ordinalOrName} element is outside 32-bit integer range.`);
    }
    return num;
  }
}
