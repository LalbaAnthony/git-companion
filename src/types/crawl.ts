import type { Repo } from '../utils/repo.js';

export type PushReason = 'uncommitted' | 'unpushed' | 'no-upstream';

export interface RepoToPush {
  readonly repo: Repo;
  readonly reason: PushReason;
}

export type Outcome = 'synced' | 'skipped' | 'failed';

export interface CommitSettings {
  readonly defaultMessage: string;
  // Command line printing a suggested commit message; undefined without --message-command
  readonly messageCommand: string | undefined;
  // The message command whose output is committed without question; undefined
  // without --yes or without --message-command
  readonly acceptedCommand: string | undefined;
  // A clean repository is pushed without question, so without a terminal too;
  // true with --yes
  readonly pushWithoutAsking: boolean;
  // Commit messages must follow Conventional Commits; false with --no-conventional
  readonly conventional: boolean;
}
