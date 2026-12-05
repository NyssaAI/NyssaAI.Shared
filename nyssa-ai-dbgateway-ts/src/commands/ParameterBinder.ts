// Responsibility: Define parameter binding contract for typed database commands.
// Public interface:
// `-- ParameterBinder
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
//     `-- names

export interface ParameterBinder {
  readonly count: number;
  readonly names: readonly string[];
  add(name: string, value: unknown): void;
  addNull(name: string): void;
  addVector(name: string, values: Float32Array | readonly number[]): void;
  addNullableVector(name: string, values: Float32Array | readonly number[] | null): void;
  addJson(name: string, json: string | null): void;
  addStringArray(name: string, values: readonly string[] | null): void;
  addGuidArray(name: string, values: readonly string[] | null): void;
  addInt64Array(name: string, values: readonly (bigint | number)[] | null): void;
  addInt32Array(name: string, values: readonly number[] | null): void;
  get(name: string): unknown;
  has(name: string): boolean;
  clear(): void;
}
