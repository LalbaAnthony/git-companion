import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { UsageError } from '../errors.js';
import type {
  CommandContext,
  MultipleStringOptionSpec,
  ProcessRunner,
} from '../types/command.js';
import type {
  DiscoveryTargets,
  FolderToCrawl,
  RepoScan,
} from '../types/discovery.js';
import { mapConcurrently } from './concurrency.js';
import { canonicalPath, isDirectory } from './fs.js';
import { Repo } from './repo.js';

// Repository discovery shared by every function that walks repositories
// (crawl, stray, unhooked): it must stay strictly the same in all of them. Only the
// description of --repo differs, so each function declares that option itself.

export const folderOption = {
  type: 'string',
  short: 'f',
  multiple: true,
  valueName: 'depth:path',
  description:
    'Folder searched for repositories, <depth> levels below its direct children',
} as const satisfies MultipleStringOptionSpec;

// A leading ~ is expanded because PowerShell passes it as is to native programs
function expandHome(value: string, homeDir: string): string {
  if (value === '~') {
    return homeDir;
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(2));
  }
  return value;
}

export function resolvePath(value: string, context: CommandContext): string {
  return path.resolve(context.cwd, expandHome(value, context.homeDir));
}

function parseRepoPath(
  value: string,
  context: CommandContext,
  commandName: string,
): string {
  if (value === '') {
    throw new UsageError("option '--repo' requires a non-empty path", commandName);
  }
  return resolvePath(value, context);
}

// <depth>:<path>, split on the first colon only, so 2:C:\Users stays valid
function parseFolder(
  value: string,
  context: CommandContext,
  commandName: string,
): FolderToCrawl {
  const match = /^(\d+):(.+)$/s.exec(value);
  const depth = match?.[1];
  const folderPath = match?.[2];
  if (depth === undefined || folderPath === undefined) {
    throw new UsageError(
      `option '--folder' expects <depth>:<path>, got '${value}'`,
      commandName,
    );
  }
  return { path: resolvePath(folderPath, context), maxDepth: Number(depth) };
}

export function parseDiscoveryTargets(
  repoValues: readonly string[],
  folderValues: readonly string[],
  context: CommandContext,
  commandName: string,
): DiscoveryTargets {
  const repoPaths = repoValues.map((value) =>
    parseRepoPath(value, context, commandName),
  );
  const folders = folderValues.map((value) =>
    parseFolder(value, context, commandName),
  );
  if (repoPaths.length === 0 && folders.length === 0) {
    throw new UsageError(
      "at least one '--repo' or '--folder' is required",
      commandName,
    );
  }
  return { repoPaths, folders };
}

export function compareCaseInsensitive(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

async function crawlChildren(
  folderPath: string,
  maxDepth: number,
  currentDepth: number,
  runner: ProcessRunner,
): Promise<Repo[]> {
  const repos: Repo[] = [];

  let entries: string[];
  try {
    entries = await readdir(folderPath);
  } catch {
    // Missing or unreadable directory (permissions, broken mount...): skipped
    return repos;
  }

  // NTFS returns entries sorted while ext4/btrfs return them in arbitrary
  // order. Sort case-insensitively to get the same order on every platform.
  for (const entry of entries.sort(compareCaseInsensitive)) {
    // Never explore the internals of a repository
    if (entry === '.git') {
      continue;
    }
    const entryPath = path.join(folderPath, entry);
    const repo = new Repo(entryPath, runner);
    if (await repo.isRepo()) {
      // A repository stops the descent
      repos.push(repo);
    } else if (currentDepth < maxDepth && (await isDirectory(entryPath))) {
      repos.push(
        ...(await crawlChildren(entryPath, maxDepth, currentDepth + 1, runner)),
      );
    }
  }
  return repos;
}

// Unlike its children, the folder itself is explored even when it is a repository
async function crawlFolder(
  folder: FolderToCrawl,
  runner: ProcessRunner,
): Promise<Repo[]> {
  const root = new Repo(folder.path, runner);
  const repos = (await root.isRepo()) ? [root] : [];
  repos.push(...(await crawlChildren(folder.path, folder.maxDepth, 0, runner)));
  return repos;
}

// Keeps the first occurrence of every repository, in discovery order
async function deduplicate(repos: readonly Repo[]): Promise<Repo[]> {
  const seen = new Set<string>();
  const unique: Repo[] = [];
  for (const repo of repos) {
    const key = await canonicalPath(repo.path);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(repo);
    }
  }
  return unique;
}

// The --repo paths that are repositories, in order, then the repositories
// found in every folder, each repository kept at its first occurrence
export async function discoverRepos(
  targets: DiscoveryTargets,
  runner: ProcessRunner,
): Promise<Repo[]> {
  const found: Repo[] = [];
  for (const repoPath of targets.repoPaths) {
    const repo = new Repo(repoPath, runner);
    if (await repo.isRepo()) {
      found.push(repo);
    }
  }
  for (const folder of targets.folders) {
    found.push(...(await crawlFolder(folder, runner)));
  }
  return deduplicate(found);
}

// Repositories scanned at the same time. A scan mostly waits for git, and on
// some Windows machines starting a process costs hundreds of milliseconds.
const scanConcurrency = 8;

// Sets aside the repositories that opt out with a .nogitautomation file, then
// scans the others in parallel. A scan must not print anything: the function
// reports the results afterwards, in discovery order.
export async function scanRepos<Result>(
  repos: readonly Repo[],
  scan: (repo: Repo) => Promise<Result>,
): Promise<RepoScan<Result>> {
  const skipped: Repo[] = [];
  const kept: Repo[] = [];
  for (const repo of repos) {
    if (await repo.shouldSync()) {
      kept.push(repo);
    } else {
      skipped.push(repo);
    }
  }
  const scanned = await mapConcurrently(kept, scanConcurrency, async (repo) => ({
    repo,
    result: await scan(repo),
  }));
  return { skipped, scanned };
}

export function repoNames(repos: readonly Repo[]): string {
  return repos.map((repo) => repo.name).join(', ');
}
