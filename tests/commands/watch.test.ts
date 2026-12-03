import { mkdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands } from '../../src/commands/index.js';
import { InterruptedError } from '../../src/errors.js';
import { main } from '../../src/main.js';
import type { CommandContext } from '../../src/types/command.js';
import { createContext } from '../fixtures/commands.js';
import { createRepo, createSandbox, git } from '../fixtures/git.js';
import type { Sandbox } from '../types/git.js';

type Overrides = Partial<
  Pick<CommandContext, 'stdoutIsTerminal' | 'colors'>
>;

const clearScreen = '\u001b[H\u001b[J\n';
const escape = '\u001b[';
const time = String.raw`\d{2}:\d{2}:\d{2}`;

let sandbox: Sandbox;

beforeEach(async () => {
  sandbox = await createSandbox();
});

afterEach(async () => {
  await sandbox.cleanup();
});

function start(args: string[], cwd: string, overrides: Overrides = {}) {
  const interruption = new AbortController();
  const context = createContext({
    cwd,
    homeDir: sandbox.root,
    stdoutIsTerminal: true,
    signal: interruption.signal,
    ...overrides,
  });
  const running = main({
    argv: ['watch', ...args],
    registry: commands,
    context,
    debug: false,
  });
  const result = async () => ({
    exitCode: await running,
    stdout: context.stdout.text(),
    stderr: context.stderr.text(),
  });

  return {
    frames: () => context.stdout.text().split(clearScreen).slice(1),
    // Resolves once the function drew the given number of frames
    waitForFrames: (count: number) =>
      vi.waitFor(
        () => {
          expect(
            context.stdout.text().split(clearScreen).length - 1,
          ).toBeGreaterThanOrEqual(count);
        },
        { timeout: 20_000, interval: 20 },
      ),
    // Ctrl+C, as the SIGINT listener of cli.ts does
    interrupt: () => {
      interruption.abort(new InterruptedError());
      return result();
    },
    result,
  };
}

function watch(args: string[], cwd: string, overrides: Overrides = {}) {
  return start(args, cwd, overrides).result();
}

function frameHeader(seconds: number): RegExp {
  return new RegExp(`^Every ${String(seconds)}s: git status -sb {4}${time}\\n\\n`);
}

describe('watch: arguments', () => {
  it.each([
    [['--interval=0'], '0'],
    [['-i', '00'], '00'],
    [['--interval=-1'], '-1'],
    [['-i', '1.5'], '1.5'],
    [['-i', '+5'], '+5'],
    [['-i', '1e3'], '1e3'],
    [['-i', 'abc'], 'abc'],
    [['-i', ' \t '], ' \t '],
    [['--interval='], ''],
  ])('rejects %j', async (args, value) => {
    const result = await watch(args, sandbox.workspace);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      `git-companion: option '--interval' expects a whole number of seconds of at least 1, got '${value}'\n`,
    );
    expect(result.stderr).toContain('git-companion watch [options]');
    expect(result.stdout).toBe('');
  });

  it('documents its options', async () => {
    const result = await watch(['--help'], sandbox.workspace);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      'Show git status -sb of the current repository, refreshed every few seconds, without changing anything\n',
    );
    expect(result.stdout).toContain(
      '  -i, --interval <seconds>   Seconds between two refreshes, a whole number of at least 1 (default: 5)\n',
    );
  });

  it('refuses to run when stdout is not a terminal', async () => {
    const a = await createRepo(sandbox, 'a');

    const result = await watch([], a.path, { stdoutIsTerminal: false });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(
      'git-companion: cannot watch: stdout is not a terminal\n',
    );
    expect(result.stdout).toBe('');
  });
});

describe('watch: checks', { timeout: 60_000 }, () => {
  it('fails outside of a repository', async () => {
    const result = await watch([], sandbox.workspace);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('Not a git repository.\n');
    expect(result.stderr).toBe('');
  });

  it('fails below the root of the repository', async () => {
    const a = await createRepo(sandbox, 'a');
    const sub = path.join(a.path, 'sub');
    await mkdir(sub);

    const result = await watch([], sub);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe(
      `Not at repo root (${await realpath(a.path)}). Aborting.\n`,
    );
    expect(result.stderr).toBe('');
  });
});

describe('watch: rounds', { timeout: 60_000 }, () => {
  it('draws the status of the repository until Ctrl+C', async () => {
    const a = await createRepo(sandbox, 'a');
    await writeFile(path.join(a.path, 'new.txt'), 'new\n');

    const watching = start([], a.path);
    await watching.waitForFrames(1);
    const result = await watching.interrupt();

    expect(result.exitCode).toBe(130);
    expect(result.stdout.startsWith(clearScreen)).toBe(true);
    expect(watching.frames()).toHaveLength(1);
    expect(watching.frames()[0]).toMatch(
      new RegExp(
        `^Every 5s: git status -sb {4}${time}\\n\\n## main\\.\\.\\.origin/main\\n\\?\\? new\\.txt\\n\\nStopped watching\\.\\n$`,
      ),
    );
    expect(result.stderr).toBe('');
  });

  it('redraws the status after each interval', async () => {
    const a = await createRepo(sandbox, 'a');

    const watching = start(['-i', ' 1 '], a.path);
    await watching.waitForFrames(1);
    await writeFile(path.join(a.path, 'later.txt'), 'later\n');
    await vi.waitFor(
      () => {
        expect(watching.frames().at(-1)).toContain('?? later.txt\n');
      },
      { timeout: 20_000, interval: 20 },
    );
    const result = await watching.interrupt();

    expect(result.exitCode).toBe(130);
    const frames = watching.frames();
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[0]).toMatch(frameHeader(1));
    expect(frames[0]).not.toContain('later.txt');
    expect(frames.at(-1)).toMatch(frameHeader(1));
  });

  it('shows a branch without upstream as git does', async () => {
    const a = await createRepo(sandbox, 'a', { remote: false });
    await git(a.path, 'switch', '-c', 'feature');

    const watching = start([], a.path);
    await watching.waitForFrames(1);
    await watching.interrupt();

    expect(watching.frames()[0]).toMatch(/\n\n## feature\n\nStopped watching\.\n$/);
  });

  it('does not write the index', async () => {
    const a = await createRepo(sandbox, 'a');
    const index = path.join(a.path, '.git', 'index');
    // A tracked file whose modification time changed: a plain git status
    // refreshes its entry in the index
    const future = new Date(Date.now() + 3_600_000);
    await utimes(path.join(a.path, 'README.md'), future, future);
    const before = await readFile(index);

    const watching = start([], a.path);
    await watching.waitForFrames(1);
    await watching.interrupt();

    expect((await readFile(index)).equals(before)).toBe(true);
    // The check above would catch a plain git status
    await git(a.path, 'status', '-sb');
    expect((await readFile(index)).equals(before)).toBe(false);
  });

  it('stops with exit code 1 when git status fails', async () => {
    const a = await createRepo(sandbox, 'a');

    const watching = start(['-i', '1'], a.path);
    await watching.waitForFrames(1);
    await rm(path.join(a.path, '.git'), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    const result = await watching.result();

    expect(result.exitCode).toBe(1);
    const frames = watching.frames();
    expect(frames.at(-1)).toMatch(
      new RegExp(`^Every 1s: git status -sb {4}${time}\\n\\ngit status failed\\.\\n$`),
    );
    expect(result.stderr).toContain('fatal: ');
  });
});

describe('watch: colors', { timeout: 60_000 }, () => {
  async function firstFrame(cwd: string, overrides: Overrides) {
    const watching = start([], cwd, overrides);
    await watching.waitForFrames(1);
    await watching.interrupt();
    const [frame = ''] = watching.frames();
    const headerEnd = frame.indexOf('\n\n');
    return { header: frame.slice(0, headerEnd), status: frame.slice(headerEnd) };
  }

  it('styles the header and keeps the colors of git', async () => {
    const a = await createRepo(sandbox, 'a');
    await writeFile(path.join(a.path, 'new.txt'), 'new\n');

    const { header, status } = await firstFrame(a.path, { colors: true });

    const styled = `${escape}96m`;
    const reset = `${escape}0m`;
    expect(header.startsWith(styled)).toBe(true);
    expect(header.endsWith(reset)).toBe(true);
    expect(header.slice(styled.length, -reset.length)).toMatch(
      new RegExp(`^Every 5s: git status -sb {4}${time}$`),
    );
    expect(status).toContain(escape);
    expect(status).toContain('new.txt');
  });

  it('leaves the output of git plain when the git config disables its colors', async () => {
    const a = await createRepo(sandbox, 'a');
    await writeFile(path.join(a.path, 'new.txt'), 'new\n');
    await git(a.path, 'config', 'color.status', 'false');

    const { header, status } = await firstFrame(a.path, { colors: true });

    expect(header).toContain(escape);
    expect(status.startsWith('\n\n## main...origin/main\n?? new.txt\n')).toBe(true);
  });

  it('writes no color when the CLI has none', async () => {
    const a = await createRepo(sandbox, 'a');
    await writeFile(path.join(a.path, 'new.txt'), 'new\n');

    const { header, status } = await firstFrame(a.path, { colors: false });

    expect(header).not.toContain(escape);
    expect(status).not.toContain(escape);
  });
});
