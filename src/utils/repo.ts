import path from 'node:path';
import type { CapturedProcess, ProcessRunner } from '../types/command.js';
import type { StatusV2, WorkingCopyState } from '../types/repo.js';
import { isDirectory, isFile, pathExists } from './fs.js';

function outputLines(stdout: string): string[] {
  return stdout.split(/\r?\n/).filter((line) => line !== '');
}

function parseStatusV2(stdout: string): StatusV2 {
  const headers = new Map<string, string>();
  let hasEntries = false;
  for (const line of outputLines(stdout)) {
    const header = /^# (\S+) (.*)$/.exec(line);
    if (header === null) {
      hasEntries = true;
    } else {
      const [, name = '', value = ''] = header;
      headers.set(name, value);
    }
  }
  return { headers, hasEntries };
}

// A Git working copy, driven through the git executable. Actions return the
// exit code of git; their output goes straight to the user.
export class Repo {
  readonly path: string;
  readonly name: string;
  readonly #runner: ProcessRunner;

  constructor(repoPath: string, runner: ProcessRunner) {
    this.path = repoPath;
    this.name = path.basename(repoPath);
    this.#runner = runner;
  }

  exists(): Promise<boolean> {
    return pathExists(this.path);
  }

  // Only a .git directory counts: worktrees and submodules, whose .git is a
  // file, are not detected
  isRepo(): Promise<boolean> {
    return isDirectory(path.join(this.path, '.git'));
  }

  // A .nogitautomation file at the root opts the repository out
  async shouldSync(): Promise<boolean> {
    return !(await isFile(path.join(this.path, '.nogitautomation')));
  }

  // Root of the working tree that contains this path, linked worktrees and
  // submodules included; undefined outside of a working tree
  async topLevel(): Promise<string | undefined> {
    const result = await this.#capture(['rev-parse', '--show-toplevel']);
    if (result.exitCode !== 0) {
      return undefined;
    }
    // git prints C:/x on Windows: resolve() gives the native form
    return path.resolve(result.stdout.replace(/\r?\n$/, ''));
  }

  // Empty on a detached HEAD
  async currentBranch(): Promise<string> {
    const result = await this.#capture(['branch', '--show-current']);
    return result.stdout.trim();
  }

  // Empty on a detached HEAD, undefined when git fails
  async readCurrentBranch(): Promise<string | undefined> {
    const result = await this.#capture(['branch', '--show-current']);
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  // Names of the configured remotes; undefined when git fails
  async remoteNames(): Promise<string[] | undefined> {
    const result = await this.#capture(['remote']);
    return result.exitCode === 0 ? outputLines(result.stdout) : undefined;
  }

  // Full names of the local and remote-tracking branches, symbolic refs such
  // as refs/remotes/origin/HEAD left out; undefined when git fails
  async branchRefs(): Promise<string[] | undefined> {
    const result = await this.#capture([
      'for-each-ref',
      '--format=%(refname)%09%(symref)',
      'refs/heads',
      'refs/remotes',
    ]);
    if (result.exitCode !== 0) {
      return undefined;
    }
    const refs: string[] = [];
    for (const line of outputLines(result.stdout)) {
      const [refName = '', symref = ''] = line.split('\t');
      if (symref === '') {
        refs.push(refName);
      }
    }
    return refs;
  }

  // Folder git runs the hooks from, as git prints it: core.hooksPath read
  // from the whole configuration, else .git/hooks. A relative value is
  // relative to the root of the working tree. undefined when git fails.
  async hooksFolder(): Promise<string | undefined> {
    const result = await this.#capture(['rev-parse', '--git-path', 'hooks']);
    return result.exitCode === 0
      ? result.stdout.replace(/\r?\n$/, '')
      : undefined;
  }

  // The local configuration takes precedence over the global one
  setHooksPath(folder: string): Promise<number> {
    return this.#run(['config', '--local', 'core.hooksPath', folder]);
  }

  async hasUncommittedChanges(): Promise<boolean> {
    // Porcelain output is stable and locale-independent. A failing git status
    // counts as dirty.
    const result = await this.#capture(['status', '--porcelain']);
    return result.exitCode !== 0 || result.stdout.trim() !== '';
  }

  // False on a detached HEAD or a branch that tracks nothing
  async hasUpstream(): Promise<boolean> {
    const result = await this.#capture([
      'rev-parse',
      '--abbrev-ref',
      '--symbolic-full-name',
      '@{u}',
    ]);
    return result.exitCode === 0;
  }

  // What hasUncommittedChanges(), hasUpstream() and a count of @{u}..HEAD
  // answer, from a single git process: on some Windows machines starting one
  // costs hundreds of milliseconds. undefined when git status fails.
  async workingCopyState(): Promise<WorkingCopyState | undefined> {
    // --ahead-behind: exact counts, whatever the configuration
    const result = await this.#capture([
      'status',
      '--porcelain=v2',
      '--branch',
      '--ahead-behind',
    ]);
    if (result.exitCode !== 0) {
      return undefined;
    }
    const { headers, hasEntries } = parseStatusV2(result.stdout);

    // On a detached HEAD, git status may still print the upstream of the
    // branch HEAD was detached from, while @{u} does not resolve
    const head = headers.get('branch.head');
    const onBranch =
      head !== undefined && head !== '(detached)' && head !== '(unknown)';
    if (!onBranch || !headers.has('branch.upstream')) {
      return { dirty: hasEntries, hasUpstream: false, ahead: undefined };
    }

    const counts = headers.get('branch.ab');
    if (counts !== undefined) {
      // +<ahead> -<behind>; +? -? (counts not computed) is not expected with
      // --ahead-behind, and leaves the count unknown
      const ahead = /^\+(\d+) /.exec(counts)?.[1];
      return {
        dirty: hasEntries,
        hasUpstream: true,
        ahead: ahead === undefined ? undefined : Number(ahead),
      };
    }
    // The counts are missing when the upstream branch no longer exists, and
    // on a branch without any commit, whose upstream may still exist
    const unborn = headers.get('branch.oid') === '(initial)';
    return {
      dirty: hasEntries,
      hasUpstream: unborn && (await this.hasUpstream()),
      ahead: undefined,
    };
  }

  pull(): Promise<number> {
    return this.#run(['pull']);
  }

  // Never merges nor rebases: fails when the local branch has diverged
  pullFastForward(): Promise<number> {
    return this.#run(['pull', '--ff-only']);
  }

  // URL of origin as configured, before any url.<base>.insteadOf rewriting;
  // undefined without origin
  async originUrl(): Promise<string | undefined> {
    const result = await this.#capture(['config', '--get', 'remote.origin.url']);
    const url = result.stdout.trim();
    return result.exitCode === 0 && url !== '' ? url : undefined;
  }

  // Creates the working copy: run from the parent directory, which must
  // exist, since the path itself does not yet
  cloneFrom(url: string): Promise<number> {
    return this.#runner.run(
      'git',
      ['clone', '--', url, this.path],
      path.dirname(this.path),
    );
  }

  // Every remote; remote-tracking branches deleted on their remote are removed
  fetchAll(): Promise<number> {
    return this.#run(['fetch', '--all', '--prune']);
  }

  status(): Promise<number> {
    return this.#run(['status', '-sb']);
  }

  // Whether git colors git status on a terminal (color.status, else
  // color.ui). False when git fails: the next git command reports the cause.
  async statusColors(): Promise<boolean> {
    const result = await this.#capture([
      'config',
      '--get-colorbool',
      'color.status',
      'true',
    ]);
    return result.exitCode === 0 && result.stdout.trim() === 'true';
  }

  // git status -sb without writing anything: a plain git status refreshes
  // .git/index under index.lock, which can make a git command run alongside
  // fail. The output is captured, so the colors are decided here.
  shortStatus(colors: boolean): Promise<CapturedProcess> {
    return this.#capture([
      '--no-optional-locks',
      '-c',
      `color.status=${colors ? 'always' : 'never'}`,
      'status',
      '-sb',
    ]);
  }

  async diffShortstat(): Promise<number> {
    const result = await this.#capture(['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = result.stdout.trim();
    return this.#run(['diff', '--shortstat', `origin/${branch}`]);
  }

  // Commits of HEAD that its upstream does not have, one line each. No pager:
  // the output goes to the terminal in the middle of a run, and a pager would
  // wait for a key on a long list.
  logUnpushed(): Promise<number> {
    return this.#run(['--no-pager', 'log', '--oneline', '@{u}..HEAD']);
  }

  add(): Promise<number> {
    return this.#run(['add', '.']);
  }

  commit(message: string): Promise<number> {
    return this.#run(['commit', '-m', message]);
  }

  push(): Promise<number> {
    return this.#run(['push']);
  }

  // Publishes a branch that has no upstream yet and makes origin/<branch> its upstream
  pushSetUpstream(branch: string): Promise<number> {
    return this.#run(['push', '-u', 'origin', branch]);
  }

  #capture(args: readonly string[]) {
    return this.#runner.capture('git', args, this.path);
  }

  #run(args: readonly string[]): Promise<number> {
    return this.#runner.run('git', args, this.path);
  }
}
