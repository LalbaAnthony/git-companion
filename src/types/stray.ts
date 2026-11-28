import type { Repo } from '../utils/repo.js';

export interface WatchedRepo {
  readonly repo: Repo;
  // The current branch, one of the watched branches
  readonly branch: string;
}

export type CheckOutcome = 'stray' | 'clean' | 'failed';
