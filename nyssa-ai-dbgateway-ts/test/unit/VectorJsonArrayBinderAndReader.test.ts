// Responsibility: Unit test vector, JSON, and 1-D scalar array parameter binding and record reading across dialects.
// Public interface:
// (none)

import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { DbParameterBinder } from "../../src/commands/DbParameterBinder.js";
import { DbRecordReader } from "../../src/commands/DbRecordReader.js";
import { SqliteConnectionAdapter } from "../../src/providers/SqliteConnectionAdapter.js";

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

function toLittleEndianFloat32Buffer(values: readonly number[]): Buffer {
  const buffer = Buffer.allocUnsafe(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    buffer.writeFloatLE(values[i]!, i * 4);
  }
  return buffer;
}

describe("Vector, JSON, and 1-D Array Parameter Binding and Reading", () => {
  it("addVectorAndNullableVector_postgresDialect_bindsPgvectorLiteral", () => {
    const binder = new DbParameterBinder();
    binder.addVector("embedding", [0.125, -0.5, 1.0]);
    binder.addNullableVector("@secondary", new Float32Array([0.5, -1.25]));

    expect(binder.count).toBe(2);

    const rewritten = binder.toPostgresParameters("SELECT @embedding, @secondary");
    expect(rewritten.sql).toBe("SELECT $1, $2");
    expect(rewritten.positionalValues).toEqual(["[0.125,-0.5,1]", "[0.5,-1.25]"]);
  });

  it("addVectorAndNullableVector_sqliteDialect_bindsLittleEndianFloat32Buffer", () => {
    const binder = new DbParameterBinder();
    const primary = [0.125, -0.5, 1.0];
    const secondary = [0.25, -2.0];

    binder.addVector("embedding", primary);
    binder.addNullableVector("@secondary", new Float32Array(secondary));

    const params = binder.toSqliteParameters();
    expect(Buffer.isBuffer(params["embedding"])).toBe(true);
    expect(params["embedding"]).toEqual(toLittleEndianFloat32Buffer(primary));
    expect(params["@embedding"]).toEqual(toLittleEndianFloat32Buffer(primary));

    expect(Buffer.isBuffer(params["secondary"])).toBe(true);
    expect(params["secondary"]).toEqual(toLittleEndianFloat32Buffer(secondary));
    expect(params["@secondary"]).toEqual(toLittleEndianFloat32Buffer(secondary));
  });

  it("addNullableVector_nullValue_bindsNullOnBothDialects", () => {
    const binder = new DbParameterBinder();
    binder.addNullableVector("embedding", null);

    expect(binder.count).toBe(1);
    expect(binder.has("embedding")).toBe(true);

    const pg = binder.toPostgresParameters("SELECT @embedding");
    expect(pg.positionalValues).toEqual([null]);

    const sqlite = binder.toSqliteParameters();
    expect(sqlite["embedding"]).toBeNull();
    expect(sqlite["@embedding"]).toBeNull();
  });

  it("addVectorAndNullableVector_emptyNonFiniteOrInvalidName_throwsError", () => {
    const binder = new DbParameterBinder();
    const invalidVectors: (Float32Array | number[])[] = [
      [],
      new Float32Array(0),
      [0.1, Number.NaN, 0.3],
      new Float32Array([0.1, Number.NaN, 0.3]),
      [Number.POSITIVE_INFINITY, 1.0],
      new Float32Array([Number.POSITIVE_INFINITY, 1.0]),
      [1.0, Number.NEGATIVE_INFINITY],
      new Float32Array([1.0, Number.NEGATIVE_INFINITY])
    ];

    for (const invalid of invalidVectors) {
      expectValidationError(() => binder.addVector("vec", invalid));
      expectValidationError(() => binder.addNullableVector("vec", invalid));
    }

    for (const invalidName of ["", "   ", "@", "  @  "]) {
      expectValidationError(() => binder.addVector(invalidName, [1.0]));
      expectValidationError(() => binder.addNullableVector(invalidName, [1.0]));
    }

    expect(binder.count).toBe(0);
  });

  it("addJson_validJsonAndNull_bindsOnPostgresAndSqlite", () => {
    const jsonObject = '{"role":"assistant","score":1}';
    const jsonArray = '[1,"two",true]';

    const binder = new DbParameterBinder();
    binder.addJson("obj", jsonObject);
    binder.addJson("@arr", jsonArray);
    binder.addJson("empty", null);
    binder.addJson("num", "42");

    expect(binder.count).toBe(4);

    const pg = binder.toPostgresParameters("INSERT INTO t (a, b, c, d) VALUES (@obj, @arr, @empty, @num)");
    expect(pg.positionalValues).toEqual([jsonObject, jsonArray, null, "42"]);

    const sqlite = binder.toSqliteParameters();
    expect(sqlite["obj"]).toBe(jsonObject);
    expect(sqlite["@obj"]).toBe(jsonObject);
    expect(sqlite["arr"]).toBe(jsonArray);
    expect(sqlite["@arr"]).toBe(jsonArray);
    expect(sqlite["empty"]).toBeNull();
    expect(sqlite["@empty"]).toBeNull();
    expect(sqlite["num"]).toBe("42");
  });

  it("addJson_blankInvalidJsonOrInvalidName_throwsError", () => {
    const binder = new DbParameterBinder();
    const invalidJsonPayloads = [
      "",
      "   ",
      "{invalid",
      "[1, 2",
      "undefined",
      "{'single':'quote'}",
      '{"a":1,}',
      "123abc"
    ];

    for (const invalidJson of invalidJsonPayloads) {
      expectValidationError(() => binder.addJson("payload", invalidJson));
    }

    for (const invalidName of ["", "   ", "@"]) {
      expectValidationError(() => binder.addJson(invalidName, "{}"));
    }

    expect(binder.count).toBe(0);
  });

  it("addScalarArrays_postgresAndSqlite_bindsTypedArraysEmptyArraysAndNull", () => {
    const guid1 = "11111111-1111-1111-1111-111111111111";
    const guid2 = "22222222-2222-2222-2222-222222222222";

    const binder = new DbParameterBinder();
    binder.addStringArray("tags", ["alpha", "beta"]);
    binder.addGuidArray("ids", [guid1, guid2]);
    binder.addInt64Array("bigs", [10n, 9000000000n]);
    binder.addInt64Array("bigNums", [10, 42]);
    binder.addInt32Array("ints", [1, -2, 3]);
    binder.addStringArray("emptyTags", []);
    binder.addGuidArray("emptyIds", []);
    binder.addInt64Array("emptyBigs", []);
    binder.addInt32Array("emptyInts", []);
    binder.addStringArray("nullTags", null);
    binder.addGuidArray("nullIds", null);
    binder.addInt64Array("nullBigs", null);
    binder.addInt32Array("nullInts", null);

    expect(binder.count).toBe(13);

    const pg = binder.toPostgresParameters(
      "SELECT @tags, @ids, @bigs, @bigNums, @ints, @emptyTags, @emptyIds, @emptyBigs, @emptyInts, @nullTags, @nullIds, @nullBigs, @nullInts"
    );
    expect(pg.positionalValues).toEqual([
      ["alpha", "beta"],
      [guid1, guid2],
      [10n, 9000000000n],
      [10n, 42n],
      [1, -2, 3],
      [],
      [],
      [],
      [],
      null,
      null,
      null,
      null
    ]);

    const sqlite = binder.toSqliteParameters();
    expect(sqlite["tags"]).toBe('["alpha","beta"]');
    expect(sqlite["ids"]).toBe(`["${guid1}","${guid2}"]`);
    expect(sqlite["bigs"]).toBe("[10,9000000000]");
    expect(sqlite["bigNums"]).toBe("[10,42]");
    expect(sqlite["ints"]).toBe("[1,-2,3]");
    expect(sqlite["emptyTags"]).toBe("[]");
    expect(sqlite["emptyIds"]).toBe("[]");
    expect(sqlite["emptyBigs"]).toBe("[]");
    expect(sqlite["emptyInts"]).toBe("[]");
    expect(sqlite["nullTags"]).toBeNull();
    expect(sqlite["nullIds"]).toBeNull();
    expect(sqlite["nullBigs"]).toBeNull();
    expect(sqlite["nullInts"]).toBeNull();
  });

  it("addScalarArrays_invalidNamesOrElementValues_throwsError", () => {
    const binder = new DbParameterBinder();
    const guid1 = "11111111-1111-1111-1111-111111111111";

    expectValidationError(() => binder.addStringArray("", ["a"]));
    expectValidationError(() => binder.addGuidArray("@", [guid1]));
    expectValidationError(() => binder.addInt64Array(" ", [1n]));
    expectValidationError(() => binder.addInt32Array("", [1]));

    expectValidationError(() => binder.addGuidArray("ids", ["not-a-guid"]));
    expectValidationError(() => binder.addInt32Array("ints", [1.5]));
    expectValidationError(() => binder.addInt32Array("ints", [2147483648]));
    expectValidationError(() => binder.addInt32Array("ints", [-2147483649]));
    expectValidationError(() => binder.addInt32Array("ints", [Number.NaN]));
    expectValidationError(() => binder.addInt64Array("bigs", [1.5]));
    expectValidationError(() => binder.addInt64Array("bigs", [Number.NaN]));

    expect(binder.count).toBe(0);
  });

  it("getVectorAndGetNullableVector_readsFloat32ArrayNumberArrayPgvectorStringUint8ArrayAndNull", async () => {
    const expected = new Float32Array([0.125, -0.5, 1.0]);
    const leBytes = new Uint8Array(toLittleEndianFloat32Buffer([0.125, -0.5, 1.0]));

    const db = new Database(":memory:");
    const adapter = new SqliteConnectionAdapter(db);
    try {
      const sqliteReader = await adapter.executeQuery(
        "SELECT '[0.125,-0.5,1]' AS strVec, @vecBlob AS blobVec, NULL AS nullVec",
        { vecBlob: Buffer.from(leBytes) }
      );
      expect(await sqliteReader.next()).toBe(true);
      expect(sqliteReader.getVector(0)).toEqual(expected);
      expect(sqliteReader.getVector("strvec")).toEqual(expected);
      expect(sqliteReader.getVector(1)).toEqual(expected);
      expect(sqliteReader.getVector("BLOBVEC")).toEqual(expected);
      expect(sqliteReader.getNullableVector(0)).toEqual(expected);
      expect(sqliteReader.getNullableVector(1)).toEqual(expected);
      expect(sqliteReader.getNullableVector(2)).toBeNull();
      expect(sqliteReader.getNullableVector("nullVec")).toBeNull();
      expect(() => sqliteReader.getVector(2)).toThrow();
    } finally {
      await adapter.close();
    }

    const nanBuffer = toLittleEndianFloat32Buffer([0.125, Number.NaN]);
    const reader = new DbRecordReader([
      {
        vecF32: new Float32Array([0.125, -0.5, 1.0]),
        vecNums: [0.125, -0.5, 1.0],
        vecPgStr: "[0.125,-0.5,1]",
        vecPgSpaced: " [ 0.125 , -0.5 , 1 ] ",
        vecUint8: leBytes,
        vecNull: null,
        badByteLen: new Uint8Array([1, 2, 3]),
        emptyBytes: new Uint8Array(0),
        nanBytes: new Uint8Array(nanBuffer),
        badStr: "invalid",
        emptyStr: "[]",
        nanArray: [0.125, Number.NaN]
      }
    ]);

    expect(await reader.next()).toBe(true);
    expect(reader.getVector("vecF32")).toEqual(expected);
    expect(reader.getVector("vecNums")).toEqual(expected);
    expect(reader.getVector("vecPgStr")).toEqual(expected);
    expect(reader.getVector("vecPgSpaced")).toEqual(expected);
    expect(reader.getVector("vecUint8")).toEqual(expected);
    expect(reader.getNullableVector("vecF32")).toEqual(expected);
    expect(reader.getNullableVector("vecNull")).toBeNull();

    expect(() => reader.getVector("vecNull")).toThrow();
    expect(() => reader.getVector("badByteLen")).toThrow();
    expect(() => reader.getVector("emptyBytes")).toThrow();
    expect(() => reader.getVector("nanBytes")).toThrow();
    expect(() => reader.getVector("badStr")).toThrow();
    expect(() => reader.getVector("emptyStr")).toThrow();
    expect(() => reader.getVector("nanArray")).toThrow();
  });

  it("getScalarArrays_readsNativeArraysJsonArraysEmptyArraysAndNull", async () => {
    const guid1 = "11111111-1111-1111-1111-111111111111";
    const guid2 = "22222222-2222-2222-2222-222222222222";

    const reader = new DbRecordReader([
      {
        tagsNative: ["alpha", "beta"],
        tagsJson: '["alpha","beta"]',
        tagsEmpty: [],
        tagsJsonEmpty: "[]",
        guidsNative: [guid1.toUpperCase(), guid2.replaceAll("-", "")],
        guidsJson: `["${guid1}","${guid2}"]`,
        guidsEmpty: [],
        bigsNative: [10n, 9000000000n],
        bigsPgStrings: ["10", "9000000000"],
        bigsPgliteNumbers: [10, 9000000000],
        bigsJson: "[10,9000000000]",
        bigsEmpty: [],
        intsNative: [1, -2, 3],
        intsJson: "[1,-2,3]",
        intsEmpty: [],
        nullCol: null,
        invalidObj: "{}",
        invalidGuidArr: '["not-a-guid"]',
        invalidIntArr: "[1.5]"
      }
    ]);

    expect(await reader.next()).toBe(true);

    expect(reader.getStringArray(0)).toEqual(["alpha", "beta"]);
    expect(reader.getNullableStringArray("TAGSNATIVE")).toEqual(["alpha", "beta"]);
    expect(reader.getStringArray("tagsJson")).toEqual(["alpha", "beta"]);
    expect(reader.getStringArray("tagsEmpty")).toEqual([]);
    expect(reader.getStringArray("tagsJsonEmpty")).toEqual([]);

    expect(reader.getGuidArray("guidsNative")).toEqual([guid1, guid2]);
    expect(reader.getNullableGuidArray("guidsJson")).toEqual([guid1, guid2]);
    expect(reader.getGuidArray("guidsEmpty")).toEqual([]);

    expect(reader.getInt64Array("bigsNative")).toEqual([10n, 9000000000n]);
    expect(reader.getInt64Array("bigsPgStrings")).toEqual([10n, 9000000000n]);
    expect(reader.getInt64Array("bigsPgliteNumbers")).toEqual([10n, 9000000000n]);
    expect(reader.getNullableInt64Array("bigsJson")).toEqual([10n, 9000000000n]);
    expect(reader.getInt64Array("bigsEmpty")).toEqual([]);

    expect(reader.getInt32Array("intsNative")).toEqual([1, -2, 3]);
    expect(reader.getNullableInt32Array("intsJson")).toEqual([1, -2, 3]);
    expect(reader.getInt32Array("intsEmpty")).toEqual([]);

    expect(reader.getNullableStringArray("nullCol")).toBeNull();
    expect(reader.getNullableGuidArray("nullCol")).toBeNull();
    expect(reader.getNullableInt64Array("nullCol")).toBeNull();
    expect(reader.getNullableInt32Array("nullCol")).toBeNull();

    expect(() => reader.getStringArray("nullCol")).toThrow();
    expect(() => reader.getGuidArray("nullCol")).toThrow();
    expect(() => reader.getInt64Array("nullCol")).toThrow();
    expect(() => reader.getInt32Array("nullCol")).toThrow();
    expect(() => reader.getStringArray("invalidObj")).toThrow();
    expect(() => reader.getGuidArray("invalidGuidArr")).toThrow();
    expect(() => reader.getInt32Array("invalidIntArr")).toThrow();
  });
});
