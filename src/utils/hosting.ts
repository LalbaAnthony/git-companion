import { CommandError } from '../errors.js';
import type { ProcessRunner } from '../types/command.js';
import type { HostListing, HostTarget, RemoteRepo } from '../types/harvest.js';
import { mapConcurrently } from './concurrency.js';
import { compareCaseInsensitive } from './discovery.js';

// Lists the repositories of a hosting service through its official CLI (gh,
// glab), which holds the authentication. Nothing is written.

// Organizations listed at the same time, one gh process each
const listConcurrency = 8;

const repositoriesField = `repositories(first: 100, after: $endCursor, ownerAffiliations: OWNER) {
  nodes { nameWithOwner isArchived isFork isEmpty sshUrl url }
  pageInfo { hasNextPage endCursor }
}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(json: string, command: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new CommandError(`unexpected output of ${command}`, { cause: error });
  }
  if (!isRecord(value)) {
    throw new CommandError(`unexpected output of ${command}`);
  }
  return value;
}

function parseObjectLines(
  stdout: string,
  command: string,
): Record<string, unknown>[] {
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => parseObject(line, command));
}

function readString(
  record: Record<string, unknown>,
  field: string,
  command: string,
): string {
  const value = record[field];
  if (typeof value !== 'string' || value === '') {
    throw new CommandError(`unexpected output of ${command}: no ${field}`);
  }
  return value;
}

// The name becomes a folder: one that would lead out of the root is refused
function splitFullName(
  fullName: string,
  command: string,
): { owner: string; name: string } {
  const slash = fullName.lastIndexOf('/');
  const owner = fullName.slice(0, Math.max(slash, 0));
  const name = fullName.slice(slash + 1);
  if (
    owner === '' ||
    !/^[\p{L}\p{N}_.-]+$/u.test(name) ||
    name === '.' ||
    name === '..'
  ) {
    throw new CommandError(
      `unexpected output of ${command}: repository name '${fullName}'`,
    );
  }
  return { owner, name };
}

function sortByFullName(repos: readonly RemoteRepo[]): RemoteRepo[] {
  return [...repos].sort((a, b) =>
    compareCaseInsensitive(a.fullName, b.fullName),
  );
}

async function captureStdout(
  runner: ProcessRunner,
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<string> {
  const result = await runner.capture(command, args, cwd);
  if (result.exitCode !== 0) {
    const details = result.stderr.trim();
    throw new CommandError(
      details === ''
        ? `${command} exited with code ${String(result.exitCode)}`
        : details,
    );
  }
  return result.stdout;
}

// Only the failures of the CLI are reported and survived: an interruption or
// a bug propagates
function failureMessage(error: unknown): string {
  if (error instanceof CommandError) {
    return error.message;
  }
  throw error;
}

function toGithubRepo(record: Record<string, unknown>): RemoteRepo {
  const fullName = readString(record, 'nameWithOwner', 'gh');
  return {
    ...splitFullName(fullName, 'gh'),
    fullName,
    sshUrl: readString(record, 'sshUrl', 'gh'),
    httpsUrl: `${readString(record, 'url', 'gh')}.git`,
    archived: record.isArchived === true,
    fork: record.isFork === true,
    empty: record.isEmpty === true,
    pendingDeletion: false,
  };
}

async function listGithub(
  host: string,
  isWantedOwner: (owner: string) => boolean,
  runner: ProcessRunner,
  cwd: string,
): Promise<HostListing> {
  // GraphQL rather than REST: only GraphQL tells whether a repository is empty.
  // --jq runs on each page, and tojson keeps one object per line.
  const query = (
    text: string,
    jq: string,
    fields: readonly string[] = [],
  ): Promise<string> =>
    captureStdout(
      runner,
      'gh',
      [
        'api',
        'graphql',
        '--hostname',
        host,
        '--paginate',
        '-f',
        `query=${text}`,
        ...fields.flatMap((field) => ['-f', field]),
        '--jq',
        jq,
      ],
      cwd,
    );

  let login: string;
  try {
    login = (await query('query { viewer { login } }', '.data.viewer.login')).trim();
    if (login === '') {
      throw new CommandError('unexpected output of gh: no login');
    }
  } catch (error) {
    return {
      repos: [],
      errors: [`Cannot list ${host}: ${failureMessage(error)}`],
    };
  }

  const errors: string[] = [];
  let organizations: string[] = [];
  try {
    const stdout = await query(
      `query($endCursor: String) { viewer { organizations(first: 100, after: $endCursor) {
  nodes { login }
  pageInfo { hasNextPage endCursor }
} } }`,
      '.data.viewer.organizations.nodes[] | tojson',
    );
    organizations = parseObjectLines(stdout, 'gh')
      .map((record) => readString(record, 'login', 'gh'))
      .sort(compareCaseInsensitive);
  } catch (error) {
    errors.push(
      `Cannot list the organizations of ${host}: ${failureMessage(error)}`,
    );
  }

  const listOwner = async (owner: string): Promise<RemoteRepo[]> => {
    const stdout =
      owner === login
        ? await query(
            `query($endCursor: String) { viewer { ${repositoriesField} } }`,
            '.data.viewer.repositories.nodes[] | tojson',
          )
        : await query(
            `query($owner: String!, $endCursor: String) { organization(login: $owner) { ${repositoriesField} } }`,
            '.data.organization.repositories.nodes[] | tojson',
            [`owner=${owner}`],
          );
    return sortByFullName(parseObjectLines(stdout, 'gh').map(toGithubRepo));
  };

  const listings = await mapConcurrently(
    [login, ...organizations].filter(isWantedOwner),
    listConcurrency,
    async (owner) => {
      try {
        return { repos: await listOwner(owner), error: undefined };
      } catch (error) {
        return {
          repos: [],
          error: `Cannot list ${owner} on ${host}: ${failureMessage(error)}`,
        };
      }
    },
  );
  const repos: RemoteRepo[] = [];
  for (const listing of listings) {
    repos.push(...listing.repos);
    if (listing.error !== undefined) {
      errors.push(listing.error);
    }
  }
  return { repos, errors };
}

function toGitlabRepo(record: Record<string, unknown>): RemoteRepo {
  const fullName = readString(record, 'path_with_namespace', 'glab');
  return {
    ...splitFullName(fullName, 'glab'),
    fullName,
    sshUrl: readString(record, 'ssh_url_to_repo', 'glab'),
    httpsUrl: readString(record, 'http_url_to_repo', 'glab'),
    archived: record.archived === true,
    fork: isRecord(record.forked_from_project),
    empty: record.empty_repo === true,
    // marked_for_deletion_at: older instances
    pendingDeletion:
      typeof record.marked_for_deletion_on === 'string' ||
      typeof record.marked_for_deletion_at === 'string',
  };
}

async function listGitlab(
  host: string,
  isWantedOwner: (owner: string) => boolean,
  runner: ProcessRunner,
  cwd: string,
): Promise<HostListing> {
  try {
    const user = parseObject(
      await captureStdout(
        runner,
        'glab',
        ['api', '--hostname', host, 'user'],
        cwd,
      ),
      'glab',
    );
    const username = readString(user, 'username', 'glab');
    const projects = parseObjectLines(
      await captureStdout(
        runner,
        'glab',
        [
          'api',
          '--hostname',
          host,
          '--paginate',
          '--output',
          'ndjson',
          'projects?membership=true&order_by=id&sort=asc&per_page=100',
        ],
        cwd,
      ),
      'glab',
    );

    const personal: RemoteRepo[] = [];
    const shared: RemoteRepo[] = [];
    for (const project of projects) {
      const repo = toGitlabRepo(project);
      if (!isWantedOwner(repo.owner)) {
        continue;
      }
      const inUserNamespace =
        isRecord(project.namespace) && project.namespace.kind === 'user';
      if (!inUserNamespace) {
        shared.push(repo);
      } else if (repo.owner.toLowerCase() === username.toLowerCase()) {
        personal.push(repo);
      }
      // Otherwise the personal project of someone else: out of scope
    }
    return {
      repos: [...sortByFullName(personal), ...sortByFullName(shared)],
      errors: [],
    };
  } catch (error) {
    return {
      repos: [],
      errors: [`Cannot list ${host}: ${failureMessage(error)}`],
    };
  }
}

export function listHost(
  target: HostTarget,
  isWantedOwner: (owner: string) => boolean,
  runner: ProcessRunner,
  cwd: string,
): Promise<HostListing> {
  return target.kind === 'github'
    ? listGithub(target.host, isWantedOwner, runner, cwd)
    : listGitlab(target.host, isWantedOwner, runner, cwd);
}

// <host>/<path> of a remote URL, in lower case, so that the SSH and HTTPS URLs
// of a repository compare equal. User, password and port are dropped, which
// also makes it safe to print. undefined for anything else, such as a local path.
export function remoteUrlKey(url: string): string | undefined {
  const match =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^/]*@)?([^/:@]+)(?::\d+)?\/(.+)$/i.exec(url) ??
    /^(?:[^/@:]+@)?([^/\\:@]{2,}):(?!\/\/)(.+)$/.exec(url);
  const host = match?.[1];
  const repoPath = match?.[2];
  if (host === undefined || repoPath === undefined) {
    return undefined;
  }
  const trimmed = repoPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  return `${host}/${trimmed}`.toLowerCase();
}
