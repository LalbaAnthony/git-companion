import type { Repo } from '../utils/repo.js';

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

export interface ScannedRepo<Result> {
  readonly repo: Repo;
  readonly result: Result;
}

// The discovered repositories split by scanRepos(), each list in discovery order
export interface RepoScan<Result> {
  // Opted out with a .nogitautomation file, not scanned
  readonly skipped: readonly Repo[];
  readonly scanned: readonly ScannedRepo<Result>[];
}
