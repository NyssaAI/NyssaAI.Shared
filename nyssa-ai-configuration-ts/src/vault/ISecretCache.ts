// Responsibility: Compatibility alias contract for pluggable in-memory or cross-process vault secret caching.
// Public interface:
// `-- ISecretCache
//     +-- clear()
//     +-- get(key)
//     +-- remove(key)
//     `-- set(key, value, ttlSeconds)

/**
 * Compatibility alias for `SecretCache`.
 */
export interface ISecretCache {
  get(key: string): string | undefined | Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  clear(): void | Promise<void>;
}
