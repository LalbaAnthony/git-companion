import { execFile } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../../src/commands/index.js';
import { main } from '../../src/main.js';
import type { CommandContext, ProcessRunner } from '../../src/types/command.js';
import { createContext } from '../fixtures/commands.js';
import { createRepo, createSandbox, git } from '../fixtures/git.js';
import type { Sandbox } from '../types/git.js';

const execFileAsync = promisify(execFile);

let sandbox: Sandbox;

beforeEach(async () => {
  sandbox = await createSandbox();
});

afterEach(async () => {
  await sandbox.cleanup();
});

// The git subcommand given in failingGitCommand fails without running
async function unhooked(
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
  const fails = (command: string, commandArgs: readonly string[]) =>
    command === 'git' && commandArgs[0] === failingGitCommand;
  const runner: ProcessRunner = {
    capture: (command, commandArgs, cwd) =>
      fails(command, commandArgs)
        ? Promise.resolve({ exitCode: 128, stdout: '', stderr: '' })
        : context.runner.capture(command, commandArgs, cwd),
    run: (command, commandArgs, cwd) =>
      fails(command, commandArgs)
        ? Promise.resolve(128)
        : context.runner.run(command, commandArgs, cwd),
    captureShell: (commandLine, cwd) =>
      context.runner.captureShell(commandLine, cwd),
  };
  const exitCode = await main({
    argv: ['unhooked', ...args],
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

// A repository without remote that contains the given folders
async function createHookedRepo(
  name: string,
  folders: readonly string[] = ['.githooks'],
): Promise<string> {
  const { path: repoPath } = await createRepo(sandbox, name, { remote: false });
  for (const folder of folders) {
    await mkdir(path.join(repoPath, folder), { recursive: true });
  }
  return repoPath;
}

// undefined when the local configuration does not set core.hooksPath
async function localHooksPath(repoPath: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['config', '--local', 'core.hooksPath'],
      { cwd: repoPath },
    );
    return stdout.trim();
  } catch {
    return undefined;
  }
}

// git reads backslashes in a configuration file as escapes
function configPath(target: string): string {
  return target.replaceAll('\\', '/');
}

async function setGlobalHooksPath(value: string): Promise<void> {
  await appendFile(
    path.join(sandbox.root, 'gitconfig'),
    `[core]\n\thooksPath = ${value}\n`,
  );
}

describe('unhooked: arguments', () => {
  it('requires at least one --repo or --folder', async () => {
    const result = await unhooked([]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      "git-companion: at least one '--repo' or '--folder' is required\nUsage:\n  git-companion unhooked [options]",
    );
  });

  it.each([
    [['--repo', 'a', '--path='], "option '--path' requires a non-empty path"],
    [['--repo', 'a', '-p', '.githooks', '-p', ' \t '], "option '--path' requires a non-empty path"],
    [['--repo', 'a', '-p', '/hooks'], "option '--path' expects a path inside the repository, got '/hooks'"],
    [['--repo', 'a', '-p', '~'], "option '--path' expects a path inside the repository, got '~'"],
    [['--repo', 'a', '-p', '~/hooks'], "option '--path' expects a path inside the repository, got '~/hooks'"],
    [['--repo', 'a', '-p', '..'], "option '--path' expects a path inside the repository, got '..'"],
    [['--repo', 'a', '-p', '../hooks'], "option '--path' expects a path inside the repository, got '../hooks'"],
    [['--repo', 'a', '-p', 'hooks/../../x'], "option '--path' expects a path inside the repository, got 'hooks/../../x'"],
  ])('rejects %j', async (args, message) => {
    const result = await unhooked(args);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`git-companion: ${message}\n`);
    expect(result.stdout).toBe('');
  });

  it.runIf(process.platform === 'win32').each([
    'C:\\hooks',
    'C:hooks',
    '\\\\server\\share\\hooks',
  ])('rejects the Windows path %s', async (value) => {
    const result = await unhooked(['--repo', 'a', '-p', value]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      `git-companion: option '--path' expects a path inside the repository, got '${value}'\n`,
    );
  });

  it('documents its options', async () => {
    const result = await unhooked(['--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      'Report the repositories that contain a hooks folder that git does not use\n',
    );
    expect(result.stdout).toContain(
      '  -r, --repo <path>           Repository to check (repeatable)\n',
    );
    expect(result.stdout).toContain(
      '  -f, --folder <depth:path>   Folder searched for repositories, <depth> levels below its direct children (repeatable)\n',
    );
    expect(result.stdout).toContain(
      '  -p, --path <path>           Hooks folder, relative to the repository root, replacing .githooks (repeatable)\n',
    );
    expect(result.stdout).toContain(
      '  -x, --fix                   Point core.hooksPath to the first hooks folder found\n',
    );
  });
});

describe('unhooked: check', { timeout: 60_000 }, () => {
  it('reports a repository whose .githooks is not used by git, without changing it', async () => {
    const a = await createHookedRepo('a');
    await createRepo(sandbox, 'b', { remote: false });
    const c = await createHookedRepo('c');
    await git(c, 'config', 'core.hooksPath', '.githooks');

    const result = await unhooked(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(
      [
        'Crawling folders and scanning repos...\n',
        '\n0 repo(s) skipped : \n',
        '\n2 repo(s) with hooks : a, c\n',
        '\n',
        'a has .githooks but git uses .git/hooks\n',
        '\n\n1 unhooked repo(s) : a\n\n',
      ].join(''),
    );
    expect(await localHooksPath(a)).toBeUndefined();
  });

  it('prints that no repository is unhooked', async () => {
    const a = await createHookedRepo('a');
    await git(a, 'config', 'core.hooksPath', '.githooks/');

    const result = await unhooked(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(
      [
        'Crawling folders and scanning repos...\n',
        '\n0 repo(s) skipped : \n',
        '\n1 repo(s) with hooks : a\n',
        '\n\nNo unhooked repo.\n\n',
      ].join(''),
    );
  });

  it('accepts an absolute core.hooksPath that leads to the folder', async () => {
    const a = await createHookedRepo('a');
    await git(a, 'config', 'core.hooksPath', configPath(path.join(a, '.githooks')));

    const result = await unhooked(['--repo', a]);

    expect(result.stdout.endsWith('\n\nNo unhooked repo.\n\n')).toBe(true);
  });

  it('accepts a core.hooksPath inside the folder, even when it does not exist', async () => {
    const a = await createHookedRepo('a', ['.husky']);
    await git(a, 'config', 'core.hooksPath', '.husky/_');

    const result = await unhooked(['--repo', a, '-p', '.husky']);

    expect(result.stdout).toContain('\n1 repo(s) with hooks : a\n');
    expect(result.stdout.endsWith('\n\nNo unhooked repo.\n\n')).toBe(true);
  });

  it('reports a core.hooksPath that leads to another folder', async () => {
    const a = await createHookedRepo('a', ['.githooks', '.githooks-old']);
    await git(a, 'config', 'core.hooksPath', '.githooks-old');

    const result = await unhooked(['--repo', a]);

    expect(result.stdout).toContain('a has .githooks but git uses .githooks-old\n');
    expect(result.stdout.endsWith('\n\n1 unhooked repo(s) : a\n\n')).toBe(true);
  });

  it('reads core.hooksPath from the global configuration', async () => {
    const a = await createHookedRepo('a');
    const globalHooks = configPath(path.join(sandbox.root, 'global-hooks'));
    await setGlobalHooksPath(globalHooks);

    const result = await unhooked(['--repo', a]);

    expect(result.stdout).toContain(`a has .githooks but git uses ${globalHooks}\n`);
  });

  it('lists every folder present, in --path order, each once', async () => {
    const a = await createHookedRepo('a', ['.githooks', '.hooks']);

    const result = await unhooked([
      '--repo',
      a,
      '-p',
      '.hooks',
      '-p',
      '.missing',
      '-p',
      '.githooks',
      '-p',
      './.githooks/',
    ]);

    expect(result.stdout).toContain('a has .hooks, .githooks but git uses .git/hooks\n');
  });

  it('is satisfied when git uses any of the folders present', async () => {
    const a = await createHookedRepo('a', ['.githooks', '.hooks']);
    await git(a, 'config', 'core.hooksPath', '.hooks');

    const result = await unhooked(['--repo', a, '-p', '.githooks', '-p', '.hooks']);

    expect(result.stdout.endsWith('\n\nNo unhooked repo.\n\n')).toBe(true);
  });

  it('replaces the default folder with --path, trimmed', async () => {
    await createHookedRepo('a');
    await createHookedRepo('b', ['.hooks']);

    const result = await unhooked(['--folder', '0:.', '-p', ' .hooks ']);

    expect(result.stdout).toContain('\n1 repo(s) with hooks : b\n');
    expect(result.stdout).toContain('b has .hooks but git uses .git/hooks\n');
    expect(result.stdout).not.toContain('a has');
  });

  it('accepts a path that climbs back into the repository', async () => {
    const a = await createHookedRepo('a');

    const result = await unhooked(['--repo', a, '-p', 'tools/../.githooks']);

    expect(result.stdout).toContain('a has tools/../.githooks but git uses .git/hooks\n');
  });

  it('ignores a file named like the folder', async () => {
    const { path: a } = await createRepo(sandbox, 'a', { remote: false });
    await writeFile(path.join(a, '.githooks'), '');

    const result = await unhooked(['--repo', a]);

    expect(result.stdout).toContain('\n0 repo(s) with hooks : \n');
    expect(result.stdout.endsWith('\n\nNo unhooked repo.\n\n')).toBe(true);
  });

  it('lists the repositories that contain .nogitautomation without checking them', async () => {
    const a = await createHookedRepo('a');
    await writeFile(path.join(a, '.nogitautomation'), '');

    const result = await unhooked(['--folder', '0:.']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('\n1 repo(s) skipped : a\n');
    expect(result.stdout).toContain('\n0 repo(s) with hooks : \n');
    expect(result.stdout).not.toContain('a has');
  });
});

describe('unhooked: --fix', { timeout: 60_000 }, () => {
  it('points core.hooksPath to the first folder present, as given', async () => {
    const a = await createHookedRepo('a', ['.githooks', '.hooks']);
    const b = await createHookedRepo('b', ['.githooks']);
    const bHooks = configPath(path.join(b, '.githooks'));
    await git(b, 'config', 'core.hooksPath', bHooks);

    const result = await unhooked([
      '--folder',
      '0:.',
      '-x',
      '-p',
      '.missing',
      '-p',
      '.githooks/',
      '-p',
      '.hooks',
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      '\n2 repo(s) with hooks : a, b\n\na has .githooks/, .hooks but git uses .git/hooks\nEnabled .githooks/ in a.\n',
    );
    expect(result.stdout.endsWith('\n\n1 unhooked repo(s) : a\n1 repo(s) fixed : a\n\n')).toBe(true);
    expect(await localHooksPath(a)).toBe('.githooks/');
    expect(await localHooksPath(b)).toBe(bHooks);

    const again = await unhooked(['--folder', '0:.']);

    expect(again.stdout.endsWith('\n\nNo unhooked repo.\n\n')).toBe(true);
  });

  it('overrides a global core.hooksPath in the local configuration', async () => {
    const a = await createHookedRepo('a');
    await setGlobalHooksPath(configPath(path.join(sandbox.root, 'global-hooks')));

    const result = await unhooked(['--repo', a, '--fix']);

    expect(result.stdout).toContain('Enabled .githooks in a.\n');
    expect(await localHooksPath(a)).toBe('.githooks');
    expect((await unhooked(['--repo', a])).stdout).toContain('No unhooked repo.');
  });

  it('fails a repository whose configuration cannot be written, and keeps going', async () => {
    const a = await createHookedRepo('a');
    await writeFile(path.join(a, '.git', 'config.lock'), '');
    const b = await createHookedRepo('b');

    const result = await unhooked(['--folder', '0:.', '--fix']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      'a has .githooks but git uses .git/hooks\ngit config failed in a.\nb has .githooks but git uses .git/hooks\nEnabled .githooks in b.\n',
    );
    expect(
      result.stdout.endsWith(
        '\n\n2 unhooked repo(s) : a, b\n1 repo(s) fixed : b\n1 repo(s) failed : a\n\n',
      ),
    ).toBe(true);
    // The error of git config is shown as it is produced
    expect(result.stderr).not.toBe('');
    expect(await localHooksPath(a)).toBeUndefined();
    expect(await localHooksPath(b)).toBe('.githooks');
  });

  it('lists no fixed repository when every fix fails', async () => {
    const a = await createHookedRepo('a');

    const result = await unhooked(['--repo', a, '--fix'], {
      failingGitCommand: 'config',
    });

    expect(result.exitCode).toBe(1);
    expect(
      result.stdout.endsWith(
        '\n\n1 unhooked repo(s) : a\n0 repo(s) fixed : \n1 repo(s) failed : a\n\n',
      ),
    ).toBe(true);
  });
});

describe('unhooked: failures', { timeout: 60_000 }, () => {
  it('fails a repository whose hooks folder cannot be read, and keeps going', async () => {
    const a = await createHookedRepo('a');
    await writeFile(path.join(a, '.git', 'config'), '[broken\n');
    await createHookedRepo('b');

    const result = await unhooked(['--folder', '0:.']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      '\n2 repo(s) with hooks : a, b\n\ngit rev-parse failed in a.\nb has .githooks but git uses .git/hooks\n',
    );
    expect(
      result.stdout.endsWith('\n\n1 unhooked repo(s) : b\n1 repo(s) failed : a\n\n'),
    ).toBe(true);
  });

  it('ends with the failures when no repository is unhooked', async () => {
    const a = await createHookedRepo('a');

    const result = await unhooked(['--repo', a], {
      failingGitCommand: 'rev-parse',
    });

    expect(result.exitCode).toBe(1);
    expect(
      result.stdout.endsWith('\n\nNo unhooked repo.\n1 repo(s) failed : a\n\n'),
    ).toBe(true);
  });
});

describe('unhooked: interruption and output', { timeout: 60_000 }, () => {
  it('aborts with 130 when interrupted', async () => {
    await createHookedRepo('a');

    const result = await unhooked(['--folder', '0:.'], {
      signal: AbortSignal.abort(),
    });

    expect(result.exitCode).toBe(130);
    expect(result.stdout.endsWith('\n\nInterrupted. Aborting check.\n\n')).toBe(true);
    expect(result.stderr).toBe('');
  });

  it('styles the messages when colors are enabled', async () => {
    const result = await unhooked(['--folder', '0:missing'], { colors: true });

    expect(result.stdout).toBe(
      [
        '\u001b[97mCrawling folders and scanning repos...\u001b[0m\n',
        '\u001b[92m\n0 repo(s) skipped : \u001b[0m\n',
        '\u001b[96m\n0 repo(s) with hooks : \u001b[0m\n',
        '\u001b[92m\n\nNo unhooked repo.\n\u001b[0m\n',
      ].join(''),
    );
  });

  it('styles an unhooked repository as a warning, a fix as a success and a failure as an error', async () => {
    await createHookedRepo('a');
    const b = await createHookedRepo('b');
    await writeFile(path.join(b, '.git', 'config.lock'), '');

    const result = await unhooked(['--folder', '0:.', '--fix'], { colors: true });

    expect(result.stdout).toContain(
      '\u001b[93ma has .githooks but git uses .git/hooks\u001b[0m\n',
    );
    expect(result.stdout).toContain('\u001b[92mEnabled .githooks in a.\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[91mgit config failed in b.\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[93m\n\n2 unhooked repo(s) : a, b\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[92m1 repo(s) fixed : a\u001b[0m\n');
    expect(result.stdout).toContain('\u001b[91m1 repo(s) failed : b\n\u001b[0m\n');
  });

  it('styles an empty list of fixed repositories as a warning', async () => {
    const a = await createHookedRepo('a');

    const result = await unhooked(['--repo', a, '--fix'], {
      colors: true,
      failingGitCommand: 'config',
    });

    expect(result.stdout).toContain('\u001b[93m0 repo(s) fixed : \u001b[0m\n');
  });
});
