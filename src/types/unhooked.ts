import type { Repo } from '../utils/repo.js';
import type { Style } from './terminal.js';

export interface HookedRepo {
  readonly repo: Repo;
  // The expected hooks folders present in the repository, as given, in
  // --path order, each folder once
  readonly folders: readonly [string, ...string[]];
  // The folder git runs the hooks from, as git prints it; undefined when git
  // rev-parse failed
  readonly hooksFolder: string | undefined;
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
