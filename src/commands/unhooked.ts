import path from 'node:path';
import { AlreadyReportedError, UsageError } from '../errors.js';
import type { Style } from '../types/terminal.js';
import type {
  HookedRepo,
  HooksOutcome,
  SummaryLine,
} from '../types/unhooked.js';
import { Cli } from '../utils/cli.js';
import {
  discoverRepos,
  folderOption,
  parseDiscoveryTargets,
  repoNames,
  scanRepos,
} from '../utils/discovery.js';
import { canonicalPath, isDirectory } from '../utils/fs.js';
import type { Repo } from '../utils/repo.js';
import { defineCommand } from './define.js';

const commandName = 'unhooked';

const defaultFolders: readonly string[] = ['.githooks'];

// A hooks folder belongs to the repository: an absolute path, a drive, a
// leading ~ and a path that climbs above the root are refused
function staysInRepository(value: string): boolean {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    return false;
  }
  const normalized = path.normalize(value);
  // The root is not empty for /x, C:\x, C:x and \\server\share
  if (path.parse(normalized).root !== '') {
    return false;
  }
  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`);
}

// Given values replace the default folder instead of adding to it
function parseFolders(values: readonly string[]): readonly string[] {
  if (values.length === 0) {
    return defaultFolders;
  }
  return values.map((rawValue) => {
    const value = rawValue.trim();
    if (value === '') {
      throw new UsageError(
        "option '--path' requires a non-empty path",
        commandName,
      );
    }
    if (!staysInRepository(value)) {
      throw new UsageError(
        `option '--path' expects a path inside the repository, got '${value}'`,
        commandName,
      );
    }
    return value;
  });
}

// The expected folders that exist in the repository, in --path order. Values
// that lead to the same folder (./.githooks/, a symbolic link...) count once.
async function presentFolders(
  repo: Repo,
  folders: readonly string[],
): Promise<string[]> {
  const seen = new Set<string>();
  const present: string[] = [];
  for (const folder of folders) {
    const folderPath = path.resolve(repo.path, folder);
    if (!(await isDirectory(folderPath))) {
      continue;
    }
    const key = await canonicalPath(folderPath);
    if (!seen.has(key)) {
      seen.add(key);
      present.push(folder);
    }
  }
  return present;
}

function isWithin(folder: string, target: string): boolean {
  const relative = path.relative(folder, target);
  return (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`))
  );
}

// git uses a folder when its hooks folder is that folder or inside it: husky
// keeps its hooks in .husky and points core.hooksPath to the generated
// .husky/_. Paths are compared as written, which works for a hooks folder
// that does not exist, then with symbolic links resolved.
async function usesOneOf(
  repo: Repo,
  folders: readonly string[],
  hooksFolder: string,
): Promise<boolean> {
  const used = path.resolve(repo.path, hooksFolder);
  const canonicalUsed = await canonicalPath(used);
  for (const folder of folders) {
    const folderPath = path.resolve(repo.path, folder);
    if (
      isWithin(folderPath, used) ||
      isWithin(await canonicalPath(folderPath), canonicalUsed)
    ) {
      return true;
    }
  }
  return false;
}

// The hooks folder git uses is read here, during the scan, which runs in
// parallel, rather than by checkRepo(), which runs repository by repository
async function scanHooks(
  repo: Repo,
  folders: readonly string[],
): Promise<HookedRepo | undefined> {
  const [first, ...others] = await presentFolders(repo, folders);
  if (first === undefined) {
    return undefined;
  }
  return {
    repo,
    folders: [first, ...others],
    hooksFolder: await repo.hooksFolder(),
  };
}

async function checkRepo(
  { repo, folders, hooksFolder }: HookedRepo,
  fix: boolean,
  print: (message: string, style: Style) => void,
): Promise<HooksOutcome> {
  if (hooksFolder === undefined) {
    print(`git rev-parse failed in ${repo.name}.`, 'error');
    return 'failed';
  }
  if (await usesOneOf(repo, folders, hooksFolder)) {
    return 'enabled';
  }
  print(
    `${repo.name} has ${folders.join(', ')} but git uses ${hooksFolder}`,
    'warning',
  );
  if (!fix) {
    return 'unhooked';
  }

  const [folder] = folders;
  if ((await repo.setHooksPath(folder)) !== 0) {
    print(`git config failed in ${repo.name}.`, 'error');
    return 'fix-failed';
  }
  print(`Enabled ${folder} in ${repo.name}.`, 'success');
  return 'fixed';
}

export const unhooked = defineCommand({
  name: commandName,
  summary:
    'Report the repositories that contain a hooks folder that git does not use',
  options: {
    repo: {
      type: 'string',
      short: 'r',
      multiple: true,
      valueName: 'path',
      description: 'Repository to check',
    },
    folder: folderOption,
    path: {
      type: 'string',
      short: 'p',
      multiple: true,
      valueName: 'path',
      description:
        'Hooks folder, relative to the repository root, replacing .githooks',
    },
    fix: {
      type: 'boolean',
      short: 'x',
      description: 'Point core.hooksPath to the first hooks folder found',
    },
  },

  async run(options, context) {
    const targets = parseDiscoveryTargets(
      options.repo,
      options.folder,
      context,
      commandName,
    );
    const folders = parseFolders(options.path);

    const cli = new Cli(context);
    cli.print('Crawling folders and scanning repos...', 'white');

    const { skipped, scanned } = await scanRepos(
      await discoverRepos(targets, context.runner),
      (repo) => scanHooks(repo, folders),
    );
    const hooked: HookedRepo[] = [];
    for (const { result } of scanned) {
      if (result !== undefined) {
        hooked.push(result);
      }
    }

    cli.print(
      `\n${String(skipped.length)} repo(s) skipped : ${repoNames(skipped)}`,
      skipped.length > 0 ? 'warning' : 'success',
    );
    cli.print(
      `\n${String(hooked.length)} repo(s) with hooks : ${repoNames(hooked.map((entry) => entry.repo))}`,
      'info',
    );

    // The repositories whose hooks are used print nothing: the blank line
    // only separates the lines of the others from the list above
    let blockStarted = false;
    const printInBlock = (message: string, style: Style): void => {
      if (!blockStarted) {
        cli.print('');
        blockStarted = true;
      }
      cli.print(message, style);
    };

    const unhookedRepos: Repo[] = [];
    const fixed: Repo[] = [];
    const failed: Repo[] = [];
    for (const entry of hooked) {
      const outcome = await checkRepo(entry, options.fix, printInBlock);
      if (
        outcome === 'unhooked' ||
        outcome === 'fixed' ||
        outcome === 'fix-failed'
      ) {
        unhookedRepos.push(entry.repo);
      }
      if (outcome === 'fixed') {
        fixed.push(entry.repo);
      }
      if (outcome === 'failed' || outcome === 'fix-failed') {
        failed.push(entry.repo);
      }
    }

    const summary: SummaryLine[] = [];
    if (unhookedRepos.length === 0) {
      summary.push({ message: 'No unhooked repo.', style: 'success' });
    } else {
      summary.push({
        message: `${String(unhookedRepos.length)} unhooked repo(s) : ${repoNames(unhookedRepos)}`,
        style: 'warning',
      });
      if (options.fix) {
        summary.push({
          message: `${String(fixed.length)} repo(s) fixed : ${repoNames(fixed)}`,
          style: fixed.length > 0 ? 'success' : 'warning',
        });
      }
    }
    if (failed.length > 0) {
      summary.push({
        message: `${String(failed.length)} repo(s) failed : ${repoNames(failed)}`,
        style: 'error',
      });
    }
    // One block, two blank lines above it and one below
    summary.forEach((line, index) => {
      const before = index === 0 ? '\n\n' : '';
      const after = index === summary.length - 1 ? '\n' : '';
      cli.print(`${before}${line.message}${after}`, line.style);
    });

    if (failed.length > 0) {
      throw new AlreadyReportedError();
    }
  },

  onInterrupt(context) {
    new Cli(context).print('\n\nInterrupted. Aborting check.\n', 'warning');
  },
});
