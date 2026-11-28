import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../../src/commands/index.js';
import { main } from '../../src/main.js';
import type { CommandContext, ProcessRunner } from '../../src/types/command.js';
import { createContext } from '../fixtures/commands.js';
import { createRepo, createSandbox, git } from '../fixtures/git.js';
import type { Sandbox } from '../types/git.js';

let sandbox: Sandbox;

beforeEach(async () => {
  sandbox = await createSandbox();
});

afterEach(async () => {
  await sandbox.cleanup();
});

// The git subcommand given in failingGitCommand fails without running
async function stray(
  args: string[],
  overrides: Partial<Pick<CommandContext, 'colors' | 'signal'>> & {
    readonly failingGitCommand?: string;
  } = {},
) {
  const { failingGitCommand, ...contextOverrides } = overrides;
  const context = createContext({
    cwd: sandbox.workspace,
    homeDir: sandbox.root,
    ...contextOverrides,
  });
  const runner: ProcessRunner = {
    capture: (command, commandArgs, cwd) =>
      command === 'git' && commandArgs[0] === failingGitCommand
        ? Promise.resolve({ exitCode: 128, stdout: '', stderr: '' })
        : context.runner.capture(command, commandArgs, cwd),
    run: (command, commandArgs, cwd) =>
      context.runner.run(command, commandArgs, cwd),
    captureShell: (commandLine, cwd) =>
      context.runner.captureShell(commandLine, cwd),
  };
  const exitCode = await main({
    argv: ['stray', ...args],
    registry: commands,
    context: { ...context, runner },
    debug: false,
  });
  return {
    exitCode,
    stdout: context.stdout.text(),
    stderr: context.stderr.text(),
  };
}

function inWorkspace(...segments: string[]): string {
  return path.join(sandbox.workspace, ...segments);
}

// Publishes a new branch on the remote from another clone
async function pushBranchFromElsewhere(
  remote: string,
  branch: string,
): Promise<void> {
  const clone = await mkdtemp(path.join(sandbox.root, 'elsewhere-'));
  await git(sandbox.root, 'clone', remote, clone);
  await git(clone, 'push', 'origin', `main:${branch}`);
}

describe('stray: arguments', () => {
  it('requires at least one --repo or --folder', async () => {
    const result = await stray([]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      "git-companion: at least one '--repo' or '--folder' is required\nUsage:\n  git-companion stray [options]",
    );
  });

  it.each([
    [['--folder', 'projects'], "option '--folder' expects <depth>:<path>, got 'projects'"],
    [['--repo='], "option '--repo' requires a non-empty path"],
    [['--repo', 'a', '--branch='], "option '--branch' requires a non-empty name"],
    [['--repo', 'a', '-b', 'main', '-b', ' \t '], "option '--branch' requires a non-empty name"],
  ])('rejects %j', async (args, message) => {
    const result = await stray(args);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`git-companion: ${message}\n`);
    expect(result.stdout).toBe('');
  });

  it('documents its options', async () => {
    const result = await stray(['--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      'Report the repositories on a watched branch while other branches exist\n',
    );
    expect(result.stdout).toContain(
      '  -r, --repo <path>           Repository to check (repeatable)\n',
    );
    expect(result.stdout).toContain(
      '  -f, --folder <depth:path>   Folder searched for repositories, <depth> levels below its direct children (repeatable)\n',
    );
    expect(result.stdout).toContain(
      '  -b, --branch <name>         Branch to watch, replacing main and master (repeatable)\n',
    );
  });
});

describe('stray: check', { timeout: 60_000 }, () => {
  it('reports a repository on main that has another branch', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'branch', 'develop');
    await createRepo(sandbox, 'b');

    const result = await stray(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(
      /^Crawling folders and scanning repos\.\.\.\n\n0 repo\(s\) skipped : \n\n2 repo\(s\) on a watched branch : a, b\n\n\n/,
    );
    expect(result.stdout).toContain(`\n\n\nFetching ${a.path}...\n`);
    expect(result.stdout).toContain('a is on main, other branches : develop\n');
    expect(result.stdout).not.toContain('b is on');
    expect(result.stdout.endsWith('\n\n1 stray repo(s) : a\n\n')).toBe(true);
  });

  it('watches master as well by default', async () => {
    const a = await createRepo(sandbox, 'a', { remote: false });
    await git(a.path, 'branch', '-m', 'master');
    await git(a.path, 'branch', 'develop');

    const result = await stray(['--repo', a.path]);

    expect(result.stdout).toContain('a is on master, other branches : develop\n');
  });

  it('prints that no repository is stray', async () => {
    await createRepo(sandbox, 'a');

    const result = await stray(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.endsWith('\n\nNo stray repo.\n\n')).toBe(true);
  });

  it('ignores the repositories that are not on a watched branch', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'switch', '-c', 'develop');
    const b = await createRepo(sandbox, 'b');
    await git(b.path, 'branch', 'develop');
    await git(b.path, 'checkout', '--detach');

    const result = await stray(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('\n0 repo(s) on a watched branch : \n');
    expect(result.stdout).not.toContain('Fetching');
    expect(result.stdout.endsWith('\n\nNo stray repo.\n\n')).toBe(true);
  });

  it('replaces the default branches with --branch, trimmed', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'branch', 'develop');
    const b = await createRepo(sandbox, 'b');
    await git(b.path, 'switch', '-c', 'trunk');

    const result = await stray(['--folder', '0:.', '-b', ' trunk ']);

    expect(result.stdout).toContain('\n1 repo(s) on a watched branch : b\n');
    expect(result.stdout).toContain('b is on trunk, other branches : main\n');
    expect(result.stdout.endsWith('\n\n1 stray repo(s) : b\n\n')).toBe(true);
  });

  it('fetches the branches published on the remote since the last fetch', async () => {
    const a = await createRepo(sandbox, 'a');
    await pushBranchFromElsewhere(a.remote ?? '', 'feature');

    const result = await stray(['--repo', a.path]);

    expect(result.stdout).toContain('a is on main, other branches : feature\n');
    expect(await git(a.path, 'branch', '-r')).toContain('origin/feature');
  });

  it('prunes the remote branches deleted on the remote', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'push', 'origin', 'main:old');
    await git(a.remote ?? '', 'branch', '-D', 'old');

    const result = await stray(['--repo', a.path]);

    expect(result.stdout.endsWith('\n\nNo stray repo.\n\n')).toBe(true);
    expect(await git(a.path, 'branch', '-r')).not.toContain('origin/old');
  });

  it('merges local and remote branches by name, without origin/HEAD, sorted case-insensitively', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'branch', 'alpha');
    await git(a.path, 'push', '-u', 'origin', 'alpha');
    await git(a.path, 'push', 'origin', 'main:Zeta');
    await git(sandbox.root, 'clone', a.remote ?? '', inWorkspace('b'));
    expect(await git(inWorkspace('b'), 'branch', '-r')).toContain('origin/HEAD');

    const result = await stray(['--folder', '0:.']);

    expect(result.stdout).toContain('a is on main, other branches : alpha, Zeta\n');
    expect(result.stdout).toContain('b is on main, other branches : alpha, Zeta\n');
  });

  it('strips remote names that contain a slash', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'push', 'origin', 'main:feature');
    await git(a.path, 'remote', 'add', 'team/fork', a.remote ?? '');

    const result = await stray(['--repo', a.path]);

    expect(await git(a.path, 'branch', '-r')).toContain('team/fork/feature');
    expect(result.stdout).toContain('a is on main, other branches : feature\n');
  });

  it('checks a repository without remote', async () => {
    const a = await createRepo(sandbox, 'a', { remote: false });
    await git(a.path, 'branch', 'develop');

    const result = await stray(['--repo', a.path]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain('failed');
    expect(result.stdout).toContain('a is on main, other branches : develop\n');
  });

  it('warns about a failing fetch and checks the branches of the last fetch', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'push', 'origin', 'main:feature');
    await rm(a.remote ?? '', { recursive: true, force: true });

    const result = await stray(['--repo', a.path]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      'git fetch failed in a.\na is on main, other branches : feature\n',
    );
  });

  it('lists the repositories that contain .nogitautomation without checking them', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'branch', 'develop');
    await writeFile(path.join(a.path, '.nogitautomation'), '');

    const result = await stray(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('\n1 repo(s) skipped : a\n');
    expect(result.stdout).toContain('\n0 repo(s) on a watched branch : \n');
    expect(result.stdout).not.toContain('Fetching');
  });
});

describe('stray: failures', { timeout: 60_000 }, () => {
  it('fails a repository whose current branch cannot be read, and keeps going', async () => {
    const a = await createRepo(sandbox, 'a');
    await writeFile(path.join(a.path, '.git', 'HEAD'), 'garbage\n');
    const b = await createRepo(sandbox, 'b');
    await git(b.path, 'branch', 'develop');

    const result = await stray(['--folder', '0:.']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(
      /^Crawling folders and scanning repos\.\.\.\ngit branch failed in a\.\n\n0 repo\(s\) skipped : \n\n1 repo\(s\) on a watched branch : b\n/,
    );
    expect(result.stdout).toContain('b is on main, other branches : develop\n');
    expect(
      result.stdout.endsWith('\n\n1 stray repo(s) : b\n\n1 repo(s) failed : a\n\n'),
    ).toBe(true);
  });

  it.each(['remote', 'for-each-ref'])(
    'fails a repository whose git %s fails, and keeps going',
    async (failingGitCommand) => {
      const a = await createRepo(sandbox, 'a');
      await git(a.path, 'branch', 'develop');

      const result = await stray(['--repo', a.path], { failingGitCommand });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(`git ${failingGitCommand} failed in a.\n`);
      expect(result.stdout).not.toContain('a is on');
      expect(
        result.stdout.endsWith('\n\nNo stray repo.\n\n1 repo(s) failed : a\n\n'),
      ).toBe(true);
    },
  );
});

describe('stray: interruption and output', { timeout: 60_000 }, () => {
  it('aborts with 130 when interrupted', async () => {
    await createRepo(sandbox, 'a');

    const result = await stray(['--folder', '0:.'], {
      signal: AbortSignal.abort(),
    });

    expect(result.exitCode).toBe(130);
    expect(result.stdout.endsWith('\n\nInterrupted. Aborting check.\n\n')).toBe(true);
    expect(result.stderr).toBe('');
  });

  it('styles the messages when colors are enabled', async () => {
    const result = await stray(['--folder', '0:missing'], { colors: true });

    expect(result.stdout).toBe(
      [
        '\u001b[97mCrawling folders and scanning repos...\u001b[0m\n',
        '\u001b[92m\n0 repo(s) skipped : \u001b[0m\n',
        '\u001b[96m\n0 repo(s) on a watched branch : \u001b[0m\n',
        '\u001b[92m\n\nNo stray repo.\n\u001b[0m\n',
      ].join(''),
    );
  });

  it('styles a stray repository as a warning and a failure as an error', async () => {
    const a = await createRepo(sandbox, 'a');
    await git(a.path, 'branch', 'develop');
    const b = await createRepo(sandbox, 'b');
    await writeFile(path.join(b.path, '.git', 'HEAD'), 'garbage\n');

    const result = await stray(['--folder', '0:.'], { colors: true });

    expect(result.stdout).toContain(
      '\u001b[93ma is on main, other branches : develop\u001b[0m\n',
    );
    expect(result.stdout).toContain('\u001b[91mgit branch failed in b.\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[93m\n\n1 stray repo(s) : a\n\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[91m1 repo(s) failed : b\n\u001b[0m\n');
  });
});
