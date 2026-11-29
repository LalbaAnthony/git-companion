import path from 'node:path';
import type { ProcessRunner } from '../types/command.js';
import { isDirectory, isFile, pathExists } from './fs.js';

function outputLines(stdout: string): string[] {
  return stdout.split(/\r?\n/).filter((line) => line !== '');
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

  // Compared with the remote-tracking branch as of the last fetch. A failing
  // git rev-list counts as unpushed, like a failing status counts as dirty.
  async hasUnpushedCommits(): Promise<boolean> {
    const result = await this.#capture(['rev-list', '--count', '@{u}..HEAD']);
    return result.exitCode !== 0 || Number(result.stdout.trim()) > 0;
  }

  pull(): Promise<number> {
    return this.#run(['pull']);
  }

  // Every remote; remote-tracking branches deleted on their remote are removed
  fetchAll(): Promise<number> {
    return this.#run(['fetch', '--all', '--prune']);
  }

  status(): Promise<number> {
    return this.#run(['status', '-sb']);
  }

  async diffShortstat(): Promise<number> {
    const result = await this.#capture(['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = result.stdout.trim();
    return this.#run(['diff', '--shortstat', `origin/${branch}`]);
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
