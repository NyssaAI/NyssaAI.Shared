// Responsibility: Non-sensitive summary of a configuration namespace belonging to or shared with an application.
// Public interface:
// `-- ManifestNamespaceInfo
//     +-- existsOnDisk
//     +-- isShared
//     `-- namespace

/**
 * ManifestNamespaceInfo summarizes a configuration namespace owned by or shared with an application.
 */
export interface ManifestNamespaceInfo {
  readonly namespace: string;
  readonly isShared: boolean;
  readonly existsOnDisk: boolean;
}
