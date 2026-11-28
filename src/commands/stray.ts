import { AlreadyReportedError, UsageError } from '../errors.js';
import type { CheckOutcome, WatchedRepo } from '../types/stray.js';
import { Cli } from '../utils/cli.js';
import {
  compareCaseInsensitive,
  discoverRepos,
  folderOption,
  parseDiscoveryTargets,
  repoNames,
} from '../utils/discovery.js';
import type { Repo } from '../utils/repo.js';
import { defineCommand } from './define.js';

const commandName = 'stray';

const defaultBranches: readonly string[] = ['main', 'master'];

// Given values replace the default branches instead of adding to them
function parseBranches(values: readonly string[]): readonly string[] {
  if (values.length === 0) {
    return defaultBranches;
  }
  const branches = values.map((value) => value.trim());
  if (branches.includes('')) {
    throw new UsageError(
      "option '--branch' requires a non-empty name",
      commandName,
    );
  }
  return branches;
}

// refs/heads/x and refs/remotes/<remote>/x both give x
function branchName(ref: string, remotes: readonly string[]): string {
  const localPrefix = 'refs/heads/';
  if (ref.startsWith(localPrefix)) {
    return ref.slice(localPrefix.length);
  }
  const remoteRef = ref.slice('refs/remotes/'.length);
  // A remote name may contain slashes: the longest one that matches wins
  let remoteLength = -1;
  for (const remote of remotes) {
    if (remoteRef.startsWith(`${remote}/`) && remote.length > remoteLength) {
      remoteLength = remote.length;
    }
  }
  if (remoteLength >= 0) {
    return remoteRef.slice(remoteLength + 1);
  }
  // Ref of a remote that is no longer configured: its first segment is the remote
  const slash = remoteRef.indexOf('/');
  return slash === -1 ? remoteRef : remoteRef.slice(slash + 1);
}

function reportFailure(cli: Cli, step: string, repo: Repo): CheckOutcome {
  cli.print(`${step} failed in ${repo.name}.`, 'error');
  return 'failed';
}

async function checkRepo(
  { repo, branch }: WatchedRepo,
  cli: Cli,
): Promise<CheckOutcome> {
  cli.print('\n');
  cli.print(`Fetching ${repo.path}...`, 'white');

  if ((await repo.fetchAll()) !== 0) {
    // The branches are still checked, as of the last fetch
    cli.print(`git fetch failed in ${repo.name}.`, 'warning');
  }

  const remotes = await repo.remoteNames();
  if (remotes === undefined) {
    return reportFailure(cli, 'git remote', repo);
  }
  const refs = await repo.branchRefs();
  if (refs === undefined) {
    return reportFailure(cli, 'git for-each-ref', repo);
  }

  const others = [...new Set(refs.map((ref) => branchName(ref, remotes)))]
    .filter((name) => name !== branch)
    .sort(compareCaseInsensitive);
  if (others.length === 0) {
    return 'clean';
  }
  cli.print(
    `${repo.name} is on ${branch}, other branches : ${others.join(', ')}`,
    'warning',
  );
  return 'stray';
}

export const stray = defineCommand({
  name: commandName,
  summary:
    'Report the repositories on a watched branch while other branches exist',
  options: {
    repo: {
      type: 'string',
      short: 'r',
      multiple: true,
      valueName: 'path',
      description: 'Repository to check',
    },
    folder: folderOption,
    branch: {
      type: 'string',
      short: 'b',
      multiple: true,
      valueName: 'name',
      description: 'Branch to watch, replacing main and master',
    },
  },

  async run(options, context) {
    const targets = parseDiscoveryTargets(
      options.repo,
      options.folder,
      context,
      commandName,
    );
    const watchedBranches = parseBranches(options.branch);

    const cli = new Cli(context);
    cli.print('Crawling folders and scanning repos...', 'white');

    const skipped: Repo[] = [];
    const watched: WatchedRepo[] = [];
    const failed: Repo[] = [];

    for (const repo of await discoverRepos(targets, context.runner)) {
      if (!(await repo.shouldSync())) {
        skipped.push(repo);
        continue;
      }
      const branch = await repo.readCurrentBranch();
      if (branch === undefined) {
        reportFailure(cli, 'git branch', repo);
        failed.push(repo);
      } else if (watchedBranches.includes(branch)) {
        watched.push({ repo, branch });
      }
    }

    cli.print(
      `\n${String(skipped.length)} repo(s) skipped : ${repoNames(skipped)}`,
      skipped.length > 0 ? 'warning' : 'success',
    );
    cli.print(
      `\n${String(watched.length)} repo(s) on a watched branch : ${repoNames(watched.map((entry) => entry.repo))}`,
      'info',
    );

    const strayRepos: Repo[] = [];
    for (const entry of watched) {
      const outcome = await checkRepo(entry, cli);
      if (outcome === 'stray') {
        strayRepos.push(entry.repo);
      } else if (outcome === 'failed') {
        failed.push(entry.repo);
      }
    }

    if (strayRepos.length === 0) {
      cli.print('\n\nNo stray repo.\n', 'success');
    } else {
      cli.print(
        `\n\n${String(strayRepos.length)} stray repo(s) : ${repoNames(strayRepos)}\n`,
        'warning',
      );
    }

    if (failed.length > 0) {
      cli.print(
        `${String(failed.length)} repo(s) failed : ${repoNames(failed)}\n`,
        'error',
      );
      throw new AlreadyReportedError();
    }
  },

  onInterrupt(context) {
    new Cli(context).print('\n\nInterrupted. Aborting check.\n', 'warning');
  },
});
