import { setTimeout as sleep } from 'node:timers/promises';
import { AlreadyReportedError, CommandError, UsageError } from '../errors.js';
import { Cli } from '../utils/cli.js';
import { canonicalPath } from '../utils/fs.js';
import { Repo } from '../utils/repo.js';
import { defineCommand } from './define.js';

const commandName = 'watch';

// A longer delay makes setTimeout() fire at once, which would turn the watch
// into a busy loop of git processes: longer waits are split
const maxTimerDelay = 2 ** 31 - 1;

function parseInterval(value: string): number {
  const text = value.trim();
  const seconds = /^\d+$/.test(text) ? Number(text) : 0;
  if (seconds < 1) {
    throw new UsageError(
      `option '--interval' expects a whole number of seconds of at least 1, got '${value}'`,
      commandName,
    );
  }
  return seconds;
}

function clockTime(date: Date): string {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

// Rejects with the reason of the signal, as the runner does, so that Ctrl+C
// during the wait ends the function like Ctrl+C during git status
async function wait(seconds: number, signal: AbortSignal): Promise<void> {
  let remaining = seconds * 1000;
  while (remaining > 0) {
    const delay = Math.min(remaining, maxTimerDelay);
    try {
      await sleep(delay, undefined, { signal });
    } catch (error) {
      if (signal.aborted && signal.reason instanceof Error) {
        throw signal.reason;
      }
      throw error;
    }
    remaining -= delay;
  }
}

function fail(cli: Cli, message: string): never {
  cli.print(message, 'error');
  throw new AlreadyReportedError();
}

export const watch = defineCommand({
  name: commandName,
  summary:
    'Show git status -sb of the current repository, refreshed every few seconds, without changing anything',
  options: {
    interval: {
      type: 'string',
      short: 'i',
      valueName: 'seconds',
      description: 'Seconds between two refreshes, a whole number of at least 1',
      default: '5',
    },
  },

  async run(options, context) {
    const interval = parseInterval(options.interval);
    // On a file or a pipe, the clear-screen codes would be written as text
    if (!context.stdoutIsTerminal) {
      throw new CommandError('cannot watch: stdout is not a terminal');
    }

    const cli = new Cli(context);
    const root = await new Repo(context.cwd, context.runner).topLevel();
    if (root === undefined) {
      fail(cli, 'Not a git repository.');
    }
    if ((await canonicalPath(context.cwd)) !== (await canonicalPath(root))) {
      fail(cli, `Not at repo root (${root}). Aborting.`);
    }

    const repo = new Repo(root, context.runner);
    const colors = context.colors && (await repo.statusColors());
    const header = `Every ${String(interval)}s: git status -sb`;

    for (;;) {
      // The screen is cleared only once git is done, so it never stays blank
      // while git starts
      const status = await repo.shortStatus(colors);
      cli.clear();
      cli.print(`${header}    ${clockTime(new Date())}`, 'info');
      cli.write('\n');
      cli.write(status.stdout);
      context.stderr.write(status.stderr);
      if (status.exitCode !== 0) {
        fail(cli, 'git status failed.');
      }
      await wait(interval, context.signal);
    }
  },

  onInterrupt(context) {
    new Cli(context).print('\nStopped watching.', 'warning');
  },
});
