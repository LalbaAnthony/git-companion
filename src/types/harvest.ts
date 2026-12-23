import type { Repo } from '../utils/repo.js';

export type HostKind = 'github' | 'gitlab';

export interface HostTarget {
  readonly kind: HostKind;
  readonly host: string;
}

// A repository as its host describes it
export interface RemoteRepo {
  // Account, organization or group; <group>/<subgroup> on GitLab
  readonly owner: string;
  readonly name: string;
  // <owner>/<name>
  readonly fullName: string;
  readonly sshUrl: string;
  readonly httpsUrl: string;
  readonly archived: boolean;
  readonly fork: boolean;
  // Without any commit
  readonly empty: boolean;
  readonly pendingDeletion: boolean;
}

export interface HostListing {
  // The repositories of the account first, then the others, sorted by full name
  readonly repos: readonly RemoteRepo[];
  // What could not be listed, one message each
  readonly errors: readonly string[];
}

export type IgnoreReason =
  | 'excluded'
  | 'pending deletion'
  | 'archived'
  | 'forked'
  | 'empty';

export interface RepoFilters {
  // Empty: every owner
  readonly owners: readonly string[];
  readonly excludes: readonly string[];
  readonly archived: boolean;
  readonly forks: boolean;
}

export type HarvestAction =
  | { readonly kind: 'clone' }
  | { readonly kind: 'pull' }
  // Opted out with a .nogitautomation file
  | { readonly kind: 'opted-out' }
  // The folder holds something else, described by the message
  | { readonly kind: 'conflict'; readonly message: string };

export interface HarvestEntry {
  readonly remote: RemoteRepo;
  readonly repo: Repo;
  readonly action: HarvestAction;
}
