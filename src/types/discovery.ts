export interface FolderToCrawl {
  readonly path: string;
  // 0: only the direct children of the folder are checked
  readonly maxDepth: number;
}

// What --repo and --folder ask to explore, paths resolved
export interface DiscoveryTargets {
  readonly repoPaths: readonly string[];
  readonly folders: readonly FolderToCrawl[];
}
