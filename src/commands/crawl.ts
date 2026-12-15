import { AlreadyReportedError, UsageError } from '../errors.js';
import type { CommandContext } from '../types/command.js';
import type {
  CommitSettings,
  Outcome,
  PushReason,
  RepoToPush,
} from '../types/crawl.js';
import { Cli } from '../utils/cli.js';
import {
  checkMessageOption,
  commitAnswerError,
  noConventionalOption,
} from '../utils/conventional-commit.js';
import {
  discoverRepos,
  folderOption,
  parseDiscoveryTargets,
  repoNames,
  scanRepos,
} from '../utils/discovery.js';
import { parseMessageCommand, suggestMessage } from '../utils/message-command.js';
import type { Repo } from '../utils/repo.js';
import { defineCommand } from './define.js';

const commandName = 'crawl';

const skipAnswer = 'skip';

const pushReasonMessages: Record<PushReason, string> = {
  uncommitted: 'has uncommitted changes.',
  unpushed: 'has unpushed commits.',
  'no-upstream': 'has no upstream branch.',
};

async function pushReason(repo: Repo): Promise<PushReason | undefined> {
  const state = await repo.workingCopyState();
  // A failing git status counts as dirty
  if (state === undefined || state.dirty) {
    return 'uncommitted';
  }
  if (!state.hasUpstream) {
    return 'no-upstream';
  }
  // Commits that git cannot count count as unpushed
  if (state.ahead === undefined || state.ahead > 0) {
    return 'unpushed';
  }
  return undefined;
}

// Pulls only when the repository does not need a push; resolves with the exit
// code of git pull, or undefined when nothing was pulled
async function pullUnlessPushNeeded(repo: Repo): Promise<number | undefined> {
  if ((await pushReason(repo)) !== undefined) {
    return undefined;
  }
  return repo.pull();
}

function reportFailure(cli: Cli, step: string, repo: Repo): Outcome {
  cli.print(`${step} failed in ${repo.name}.`, 'error');
  return 'failed';
}

// The commit message question confirms the push of a repository with
// uncommitted changes; a clean repository gets its own question, unless
// --yes. Resolves with the outcome when the repository stops here, undefined
// when it is pushed.
async function confirmPush(
  repo: Repo,
  settings: CommitSettings,
  cli: Cli,
  context: CommandContext,
): Promise<Outcome | undefined> {
  if (settings.pushWithoutAsking) {
    return undefined;
  }
  if (!context.interactive) {
    cli.print(
      `Cannot ask for a push confirmation in ${repo.name}: stdin is not a terminal.`,
      'error',
    );
    return 'failed';
  }
  if (await cli.questionConfirm(`Push ${repo.name}?`, 'white')) {
    return undefined;
  }
  cli.print(`Skipping ${repo.name}.`, 'warning');
  return 'skipped';
}

async function pushRepo(
  { repo, reason }: RepoToPush,
  settings: CommitSettings,
  cli: Cli,
  context: CommandContext,
): Promise<Outcome> {
  if (!(await repo.exists())) {
    cli.print(`${repo.path} does not exist. Skipping.`, 'warning');
    return 'skipped';
  }

  cli.print('\n');
  cli.print(`${repo.path} ${pushReasonMessages[reason]}`, 'info');

  const branch = await repo.currentBranch();
  cli.print(`Branch: ${branch}`, 'info');

  // Intentional: the repository still needs a push, so in practice nothing is
  // pulled here
  const pullExitCode = await pullUnlessPushNeeded(repo);
  if (pullExitCode !== undefined && pullExitCode !== 0) {
    return reportFailure(cli, 'git pull', repo);
  }

  // Informational only: a failure is shown by git itself and does not stop the repository
  await repo.status();
  await repo.diffShortstat();
  if (reason === 'unpushed') {
    await repo.logUnpushed();
  }

  if (branch === '') {
    cli.print(`Detached HEAD in ${repo.name}.`, 'error');
    return 'failed';
  }

  if (reason === 'uncommitted') {
    let message: string;
    if (settings.acceptedCommand !== undefined) {
      // --yes: no question, so no terminal is needed, and no fallback
      const output = await suggestMessage(
        settings.acceptedCommand,
        repo.path,
        settings.conventional,
        true,
        cli,
        context,
        repo.name,
      );
      if (output === undefined) {
        return 'failed';
      }
      message = output;
    } else {
      if (!context.interactive) {
        cli.print(
          `Cannot ask for a commit message in ${repo.name}: stdin is not a terminal.`,
          'error',
        );
        return 'failed';
      }

      const suggestion =
        settings.messageCommand === undefined
          ? undefined
          : await suggestMessage(
              settings.messageCommand,
              repo.path,
              settings.conventional,
              false,
              cli,
              context,
              repo.name,
            );

      // There is always a suggestion, and no implicit fallback: the default
      // message is only committed when it is accepted, and a blank answer
      // (suggestion discarded with Backspace) keeps the question open, like a
      // message that does not follow Conventional Commits
      message = (
        await cli.questionText(
          `Enter the commit message (enter '${skipAnswer}' to skip)`,
          'white',
          {
            default: suggestion ?? settings.defaultMessage,
            validate: (value) =>
              value.trim() === skipAnswer
                ? undefined
                : commitAnswerError(value, settings.conventional),
          },
        )
      ).trim();
      if (message === skipAnswer) {
        cli.print(`Skipping ${repo.name}.`, 'warning');
        return 'skipped';
      }
    }

    if ((await repo.add()) !== 0) {
      return reportFailure(cli, 'git add', repo);
    }
    if ((await repo.commit(message)) !== 0) {
      return reportFailure(cli, 'git commit', repo);
    }
  } else {
    const outcome = await confirmPush(repo, settings, cli, context);
    if (outcome !== undefined) {
      return outcome;
    }
  }

  const pushExitCode = (await repo.hasUpstream())
    ? await repo.push()
    : await repo.pushSetUpstream(branch);
  if (pushExitCode !== 0) {
    return reportFailure(cli, 'git push', repo);
  }

  cli.print(
    reason === 'uncommitted'
      ? `${repo.name} committed and pushed.`
      : `${repo.name} pushed.`,
    'success',
  );
  return 'synced';
}

async function pullRepo(repo: Repo, cli: Cli): Promise<Outcome> {
  if (!(await repo.exists())) {
    cli.print(`${repo.path} does not exist. Skipping.`, 'warning');
    return 'skipped';
  }

  cli.print('\n');
  cli.print(`Pulling ${repo.path}...`, 'white');

  const exitCode = await pullUnlessPushNeeded(repo);
  if (exitCode === undefined) {
    return 'skipped';
  }
  return exitCode === 0 ? 'synced' : reportFailure(cli, 'git pull', repo);
}

export const crawl = defineCommand({
  name: commandName,
  summary:
    'Commit and push the repositories that need it, pull the others',
  options: {
    repo: {
      type: 'string',
      short: 'r',
      multiple: true,
      valueName: 'path',
      description: 'Repository to sync',
    },
    folder: folderOption,
    'default-message': {
      type: 'string',
      short: 'm',
      valueName: 'message',
      default: 'feat: various updates',
      description:
        'Commit message suggested when no message command output is available',
    },
    'message-command': {
      type: 'string',
      short: 'c',
      valueName: 'command',
      description:
        'Shell command run in each repository to commit, whose output is suggested as the message',
    },
    // Not the yesOption of acp: here --yes also confirms the push, and does
    // not require --message-command
    yes: {
      type: 'boolean',
      short: 'y',
      description:
        'Push without asking, and commit the output of the message command without asking',
    },
    'no-conventional': noConventionalOption,
  },

  async run(options, context) {
    const targets = parseDiscoveryTargets(
      options.repo,
      options.folder,
      context,
      commandName,
    );
    const conventional = !options['no-conventional'];
    const defaultMessage = options['default-message'].trim();
    if (defaultMessage === '') {
      throw new UsageError(
        "option '--default-message' requires a non-empty message",
        commandName,
      );
    }
    if (conventional) {
      checkMessageOption(defaultMessage, 'default-message', commandName);
    }
    const messageCommand = parseMessageCommand(
      options['message-command'],
      commandName,
    );
    const settings: CommitSettings = {
      defaultMessage,
      messageCommand,
      // --yes without --message-command still asks the commit message
      acceptedCommand: options.yes ? messageCommand : undefined,
      pushWithoutAsking: options.yes,
      conventional,
    };

    const cli = new Cli(context);
    cli.print('Crawling folders and scanning repos...', 'white');

    const { skipped, scanned } = await scanRepos(
      await discoverRepos(targets, context.runner),
      pushReason,
    );
    const toPush: RepoToPush[] = [];
    const toPull: Repo[] = [];
    for (const { repo, result: reason } of scanned) {
      if (reason === undefined) {
        toPull.push(repo);
      } else {
        toPush.push({ repo, reason });
      }
    }

    cli.print(
      `\n${String(skipped.length)} repo(s) skipped : ${repoNames(skipped)}`,
      skipped.length > 0 ? 'warning' : 'success',
    );
    cli.print(
      `\n${String(toPush.length)} repo(s) to push : ${repoNames(toPush.map((entry) => entry.repo))}`,
      toPush.length > 0 ? 'warning' : 'success',
    );
    cli.print(
      `\n${String(toPull.length)} repo(s) to pull.`,
      toPull.length > 0 ? 'success' : 'info',
    );

    const failed: Repo[] = [];
    for (const entry of toPush) {
      if ((await pushRepo(entry, settings, cli, context)) === 'failed') {
        failed.push(entry.repo);
      }
    }
    for (const repo of toPull) {
      if ((await pullRepo(repo, cli)) === 'failed') {
        failed.push(repo);
      }
    }

    if (failed.length === 0) {
      cli.print('\n\nAll repos have been successfully synced.\n', 'success');
      return;
    }
    cli.print(
      `\n\n${String(failed.length)} repo(s) failed : ${repoNames(failed)}\n`,
      'error',
    );
    throw new AlreadyReportedError();
  },

  onInterrupt(context) {
    new Cli(context).print('\n\nInterrupted. Aborting sync.\n', 'warning');
  },
});
