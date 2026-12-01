// git status --porcelain=v2 --branch, split into its two kinds of lines
export interface StatusV2 {
  // The # headers by name (branch.oid, branch.head, branch.upstream, branch.ab)
  readonly headers: ReadonlyMap<string, string>;
  // At least one changed or untracked entry was printed
  readonly hasEntries: boolean;
}

// Where a working copy stands, read from a single git status
export interface WorkingCopyState {
  // Uncommitted changes or untracked files
  readonly dirty: boolean;
  // As git resolves @{u}: false on a detached HEAD, without upstream, or when
  // the upstream branch no longer exists
  readonly hasUpstream: boolean;
  // Commits of HEAD missing from the upstream, as of the last fetch; undefined
  // when git cannot count them (no upstream, branch without any commit)
  readonly ahead: number | undefined;
}
