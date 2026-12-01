// Responsibility: Represent the JSON data transfer record for a Bitwarden secret entry.
// Public interface:
// `-- BwsSecretEntry
//     +-- id
//     +-- key
//     +-- projectId
//     +-- project_id
//     +-- slug
//     `-- value

/**
 * Secret entry shape parsed from `bws secret list --output json`.
 */
export interface BwsSecretEntry {
  readonly id?: string | undefined;
  readonly key?: string | undefined;
  readonly slug?: string | undefined;
  readonly value?: string | undefined;
  readonly projectId?: string | undefined;
  readonly project_id?: string | undefined;
}
