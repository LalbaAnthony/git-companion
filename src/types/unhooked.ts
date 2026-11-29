import type { Repo } from '../utils/repo.js';
import type { Style } from './terminal.js';

export interface HookedRepo {
  readonly repo: Repo;
  // The expected hooks folders present in the repository, as given, in
  // --path order, each folder once
  readonly folders: readonly [string, ...string[]];
}

// fix-failed: unhooked, and enabling its hooks failed
export type HooksOutcome =
  | 'enabled'
  | 'unhooked'
  | 'fixed'
  | 'fix-failed'
  | 'failed';

export interface SummaryLine {
  readonly message: string;
  readonly style: Style;
}
