import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { AlreadyReportedError, CommandError, UsageError } from '../errors.js';
import type { CommandContext } from '../types/command.js';
import type {
  HarvestAction,
  HarvestEntry,
  HostKind,
  HostTarget,
  IgnoreReason,
  RemoteRepo,
  RepoFilters,
} from '../types/harvest.js';
import { Cli } from '../utils/cli.js';
import { mapConcurrently } from '../utils/concurrency.js';
import { resolvePath } from '../utils/discovery.js';
import { isDirectory, pathExists } from '../utils/fs.js';
import { listHost, remoteUrlKey } from '../utils/hosting.js';
import { Repo } from '../utils/repo.js';
import { defineCommand } from './define.js';

const commandName = 'harvest';

const defaultExcludes: readonly string[] = ['.github'];

// Local folders inspected at the same time, one git process each
const inspectConcurrency = 8;

const ignoreReasons: readonly IgnoreReason[] = [
  'excluded',
  'pending deletion',
  'archived',
  'forked',
  'empty',
];

function parseHosts(kind: HostKind, values: readonly string[]): HostTarget[] {
  const hosts = values.map((rawValue) => {
    const value = rawValue.trim();
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(value)) {
      throw new UsageError(
        `option '--${kind}' expects a host name, got '${rawValue}'`,
        commandName,
      );
    }
    return value.toLowerCase();
  });
  return [...new Set(hosts)].map((host) => ({ kind, host }));
}

function trimValues(
  option: string,
  expected: string,
  values: readonly string[],
): string[] {
  const trimmed = values.map((value) => value.trim());
  if (trimmed.includes('')) {
    throw new UsageError(
      `option '--${option}' requires a non-empty ${expected}`,
      commandName,
    );
  }
  return trimmed;
}

function parseRoot(value: string | undefined, context: CommandContext): string {
  if (value === undefined) {
    return context.cwd;
  }
  if (value.trim() === '') {
    throw new UsageError(
      "option '--root' requires a non-empty path",
      commandName,
    );
  }
  return resolvePath(value, context);
}

// A GitLab group covers its subgroups
function ownerMatches(owner: string, wanted: string): boolean {
  const actual = owner.toLowerCase();
  const expected = wanted.toLowerCase();
  return actual === expected || actual.startsWith(`${expected}/`);
}

// * stands for any characters, slashes included
function patternMatches(pattern: string, value: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i').test(value);
}

function ignoreReason(
  remote: RemoteRepo,
  filters: RepoFilters,
): IgnoreReason | undefined {
  if (
    filters.excludes.some(
      (pattern) =>
        patternMatches(pattern, remote.name) ||
        patternMatches(pattern, remote.fullName),
    )
  ) {
    return 'excluded';
  }
  if (remote.pendingDeletion) {
    return 'pending deletion';
  }
  if (remote.archived && !filters.archived) {
    return 'archived';
  }
  if (remote.fork && !filters.forks) {
    return 'forked';
  }
  return remote.empty ? 'empty' : undefined;
}

// The clones would land in the working tree of another repository
async function refuseWorkingTree(
  root: string,
  context: CommandContext,
): Promise<void> {
  // git needs an existing directory to start from
  let existing = root;
  while (!(await pathExists(existing)) && path.dirname(existing) !== existing) {
    existing = path.dirname(existing);
  }
  if (!(await isDirectory(existing))) {
    throw new CommandError(`${existing} is not a directory`);
  }
  const topLevel = await new Repo(existing, context.runner).topLevel();
  if (topLevel !== undefined) {
    throw new CommandError(
      `cannot clone into ${root}: it is inside the repository ${topLevel}`,
    );
  }
}

async function createRoot(root: string): Promise<void> {
  try {
    await mkdir(root, { recursive: true });
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
    throw new CommandError(`cannot create ${root} (${code})`, { cause: error });
  }
}

// Reads the local folder only: nothing is written and nothing is printed
async function planAction(
  remote: RemoteRepo,
  repo: Repo,
): Promise<HarvestAction> {
  if (!(await repo.exists())) {
    return { kind: 'clone' };
  }
  if (!(await repo.isRepo())) {
    return {
      kind: 'conflict',
      message: `${repo.path} exists and is not a repository`,
    };
  }
  if (!(await repo.shouldSync())) {
    return { kind: 'opted-out' };
  }
  const origin = await repo.originUrl();
  if (origin === undefined) {
    return { kind: 'conflict', message: `${repo.path} has no origin` };
  }
  if (origin === remote.sshUrl || origin === remote.httpsUrl) {
    return { kind: 'pull' };
  }
  const key = remoteUrlKey(origin);
  if (
    key !== undefined &&
    (key === remoteUrlKey(remote.sshUrl) ||
      key === remoteUrlKey(remote.httpsUrl))
  ) {
    return { kind: 'pull' };
  }
  // The URL itself may contain a password: only its key is printed
  return {
    kind: 'conflict',
    message: `the origin of ${repo.path} is ${key ?? 'another repository'}`,
  };
}

function fullNames(remotes: readonly RemoteRepo[]): string {
  return remotes.map((remote) => remote.fullName).join(', ');
}

export const harvest = defineCommand({
  name: commandName,
  summary:
    'Clone every repository of GitHub and GitLab accounts, pull the ones already cloned',
  options: {
    github: {
      type: 'string',
      multiple: true,
      valueName: 'host',
      description: 'GitHub host to list with gh, such as github.com',
    },
    gitlab: {
      type: 'string',
      multiple: true,
      valueName: 'host',
      description: 'GitLab host to list with glab, such as gitlab.com',
    },
    root: {
      type: 'string',
      short: 'r',
      valueName: 'path',
      description: 'Folder that receives the clones (default: current folder)',
    },
    owner: {
      type: 'string',
      short: 'o',
      multiple: true,
      valueName: 'name',
      description: 'Account, organization or group to keep, instead of all',
    },
    exclude: {
      type: 'string',
      short: 'e',
      multiple: true,
      valueName: 'pattern',
      description:
        'Repository to leave out, as <name> or <owner>/<name>, * allowed, replacing .github',
    },
    archived: {
      type: 'boolean',
      description: 'Include the archived repositories',
    },
    forks: { type: 'boolean', description: 'Include the forks' },
    https: { type: 'boolean', description: 'Clone over HTTPS instead of SSH' },
    'dry-run': {
      type: 'boolean',
      short: 'd',
      description: 'Show what would be cloned and pulled, without doing it',
    },
  },

  async run(options, context) {
    const targets = [
      ...parseHosts('github', options.github),
      ...parseHosts('gitlab', options.gitlab),
    ];
    if (targets.length === 0) {
      throw new UsageError(
        "at least one '--github' or '--gitlab' is required",
        commandName,
      );
    }
    const excludes = trimValues('exclude', 'pattern', options.exclude);
    const filters: RepoFilters = {
      owners: trimValues('owner', 'name', options.owner),
      // Given values replace the default pattern instead of adding to it
      excludes: excludes.length > 0 ? excludes : defaultExcludes,
      archived: options.archived,
      forks: options.forks,
    };
    const root = parseRoot(options.root, context);
    await refuseWorkingTree(root, context);

    const cli = new Cli(context);
    const isWantedOwner = (owner: string): boolean =>
      filters.owners.length === 0 ||
      filters.owners.some((wanted) => ownerMatches(owner, wanted));

    const listed: RemoteRepo[] = [];
    const incompleteHosts: string[] = [];
    for (const target of targets) {
      cli.print(`Listing the repos of ${target.host}...`, 'white');
      const { repos, errors } = await listHost(
        target,
        isWantedOwner,
        context.runner,
        context.cwd,
      );
      listed.push(...repos);
      for (const error of errors) {
        cli.print(error, 'error');
      }
      if (errors.length > 0) {
        incompleteHosts.push(target.host);
      }
    }
    cli.print('');

    const unmatchedOwners = filters.owners.filter(
      (wanted) => !listed.some((remote) => ownerMatches(remote.owner, wanted)),
    );
    if (unmatchedOwners.length > 0) {
      cli.print(
        `${String(unmatchedOwners.length)} owner(s) without repo : ${unmatchedOwners.join(', ')}`,
        'warning',
      );
    }

    // First come, first served: a name goes to the first repository that
    // passes the filters. Case is ignored, as on Windows and macOS file systems.
    const ignored = new Map<IgnoreReason, RemoteRepo[]>();
    const claimed = new Map<string, RemoteRepo>();
    const conflicts: string[] = [];
    for (const remote of listed) {
      const reason = ignoreReason(remote, filters);
      if (reason !== undefined) {
        ignored.set(reason, [...(ignored.get(reason) ?? []), remote]);
        continue;
      }
      const key = remote.name.toLowerCase();
      const holder = claimed.get(key);
      if (holder === undefined) {
        claimed.set(key, remote);
      } else {
        conflicts.push(
          `${remote.fullName} ignored : name already taken by ${holder.fullName}`,
        );
      }
    }

    const entries: HarvestEntry[] = await mapConcurrently(
      [...claimed.values()],
      inspectConcurrency,
      async (remote) => {
        const repo = new Repo(path.join(root, remote.name), context.runner);
        return { remote, repo, action: await planAction(remote, repo) };
      },
    );
    const remotesTo = (kind: HarvestAction['kind']): RemoteRepo[] =>
      entries
        .filter((entry) => entry.action.kind === kind)
        .map((entry) => entry.remote);

    for (const reason of ignoreReasons) {
      const remotes = ignored.get(reason) ?? [];
      if (remotes.length > 0) {
        cli.print(
          `${String(remotes.length)} repo(s) ${reason} : ${fullNames(remotes)}`,
          'warning',
        );
      }
    }
    const optedOut = remotesTo('opted-out');
    if (optedOut.length > 0) {
      cli.print(
        `${String(optedOut.length)} repo(s) skipped : ${fullNames(optedOut)}`,
        'warning',
      );
    }
    for (const { remote, action } of entries) {
      if (action.kind === 'conflict') {
        conflicts.push(`${remote.fullName} ignored : ${action.message}`);
      }
    }
    for (const conflict of conflicts) {
      cli.print(conflict, 'warning');
    }
    const toClone = remotesTo('clone');
    const toPull = remotesTo('pull');
    cli.print(
      `${String(toClone.length)} repo(s) to clone : ${fullNames(toClone)}`,
      'info',
    );
    cli.print(
      `${String(toPull.length)} repo(s) to pull : ${fullNames(toPull)}`,
      'info',
    );

    const failed: RemoteRepo[] = [];
    if (options['dry-run']) {
      cli.print('\n\nDry run: nothing was changed.\n', 'success');
    } else {
      if (toClone.length > 0) {
        await createRoot(root);
      }
      let cloned = 0;
      let pulled = 0;
      for (const { remote, repo, action } of entries) {
        if (action.kind === 'clone') {
          cli.print(`\n\nCloning ${remote.fullName}...`, 'white');
          const url = options.https ? remote.httpsUrl : remote.sshUrl;
          if ((await repo.cloneFrom(url)) === 0) {
            cloned += 1;
          } else {
            cli.print(`git clone failed in ${remote.fullName}.`, 'error');
            failed.push(remote);
          }
        } else if (action.kind === 'pull') {
          cli.print(`\n\nPulling ${remote.fullName}...`, 'white');
          if ((await repo.pullFastForward()) === 0) {
            pulled += 1;
          } else {
            cli.print(`git pull failed in ${remote.fullName}.`, 'error');
            failed.push(remote);
          }
        }
      }
      cli.print(
        `\n\n${String(cloned)} repo(s) cloned, ${String(pulled)} repo(s) pulled.\n`,
        'success',
      );
    }

    if (failed.length > 0) {
      cli.print(
        `${String(failed.length)} repo(s) failed : ${fullNames(failed)}\n`,
        'error',
      );
    }
    if (incompleteHosts.length > 0) {
      cli.print(
        `${String(incompleteHosts.length)} host(s) not fully listed : ${incompleteHosts.join(', ')}\n`,
        'error',
      );
    }
    if (failed.length > 0 || incompleteHosts.length > 0) {
      throw new AlreadyReportedError();
    }
  },

  onInterrupt(context) {
    new Cli(context).print('\n\nInterrupted. Aborting harvest.\n', 'warning');
  },
});
