// Responsibility: Non-sensitive metadata describing one stored configuration entry without resolving or decrypting its value.
// Public interface:
// `-- ConfigurationEntryMetadata
//     +-- isSecret
//     +-- key
//     +-- provider
//     `-- reauthRequired

/**
 * ConfigurationEntryMetadata describes one stored configuration entry without resolving or decrypting its value.
 */
export interface ConfigurationEntryMetadata {
  /** The entry key name. */
  readonly key: string;
  /** The storage provider name (`"plaintext"` for literal entries, or the configured provider name). */
  readonly provider: string;
  /** Whether the entry represents an encrypted or provider-backed secret. */
  readonly isSecret: boolean;
  /** Whether the provider requires interactive re-authorization. */
  readonly reauthRequired: boolean;
}
