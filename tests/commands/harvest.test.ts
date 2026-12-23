import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../../src/commands/index.js';
import { CommandError, InterruptedError } from '../../src/errors.js';
import { main } from '../../src/main.js';
import type {
  CapturedProcess,
  ProcessRunner,
} from '../../src/types/command.js';
import { remoteUrlKey } from '../../src/utils/hosting.js';
import { createContext } from '../fixtures/commands.js';
import {
  createRepo,
  createSandbox,
  git,
  pushFromElsewhere,
} from '../fixtures/git.js';
import type { Sandbox } from '../types/git.js';

let sandbox: Sandbox;
let root: string;

beforeEach(async () => {
  sandbox = await createSandbox();
  root = path.join(sandbox.workspace, 'root');
});

afterEach(async () => {
  await sandbox.cleanup();
});

function success(stdout: string): CapturedProcess {
  return { exitCode: 0, stdout, stderr: '' };
}

function failure(stderr: string): CapturedProcess {
  return { exitCode: 1, stdout: '', stderr };
}

function lines(objects: readonly object[]): string {
  return objects.map((object) => `${JSON.stringify(object)}\n`).join('');
}

function githubRepo(fullName: string, fields: object = {}): object {
  return {
    nameWithOwner: fullName,
    isArchived: false,
    isFork: false,
    isEmpty: false,
    sshUrl: `git@github.com:${fullName}.git`,
    url: `https://github.com/${fullName}`,
    ...fields,
  };
}

function gitlabProject(
  fullName: string,
  kind: 'user' | 'group',
  fields: object = {},
): object {
  return {
    path_with_namespace: fullName,
    ssh_url_to_repo: `ssh://git@git.example.com:2222/${fullName}.git`,
    http_url_to_repo: `https://git.example.com/${fullName}.git`,
    namespace: { kind },
    archived: false,
    empty_repo: false,
    ...fields,
  };
}

// Stands for gh, logged in as "me": repositories by owner. An owner mapped to
// a string fails with that text on stderr.
function fakeGh(
  owners: Readonly<Record<string, readonly object[] | string>>,
): (args: readonly string[]) => CapturedProcess {
  return (args) => {
    const query = args.find((arg) => arg.startsWith('query=')) ?? '';
    if (query.includes('organizations(')) {
      return success(
        lines(
          Object.keys(owners)
            .filter((owner) => owner !== 'me')
            .map((login) => ({ login })),
        ),
      );
    }
    if (!query.includes('repositories(')) {
      return success('me\n');
    }
    const owner =
      args.find((arg) => arg.startsWith('owner='))?.slice('owner='.length) ??
      'me';
    const repos = owners[owner] ?? [];
    return typeof repos === 'string' ? failure(repos) : success(lines(repos));
  };
}

function fakeGlab(
  projects: readonly object[],
): (args: readonly string[]) => CapturedProcess {
  return (args) =>
    success(
      args.includes('user')
        ? JSON.stringify({ username: 'me' })
        : lines(projects),
    );
}

async function harvest(
  args: string[],
  clis: {
    readonly gh?: (args: readonly string[]) => CapturedProcess;
    readonly glab?: (args: readonly string[]) => CapturedProcess;
  } = {},
  cwd = sandbox.workspace,
) {
  const context = createContext({ cwd, homeDir: sandbox.root });
  const calls: string[][] = [];
  const runner: ProcessRunner = {
    capture: (command, commandArgs, commandCwd) => {
      if (command === 'git') {
        return context.runner.capture(command, commandArgs, commandCwd);
      }
      calls.push([command, ...commandArgs]);
      const cli = command === 'gh' ? clis.gh : clis.glab;
      if (cli === undefined) {
        return Promise.reject(
          new CommandError(`cannot run '${command}': not found in PATH`),
        );
      }
      try {
        return Promise.resolve(cli(commandArgs));
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    },
    run: (command, commandArgs, commandCwd) =>
      context.runner.run(command, commandArgs, commandCwd),
    captureShell: (commandLine, commandCwd) =>
      context.runner.captureShell(commandLine, commandCwd),
  };
  const exitCode = await main({
    argv: ['harvest', ...args],
    registry: commands,
    context: { ...context, runner },
    debug: false,
  });
  return {
    exitCode,
    calls,
    stdout: context.stdout.text(),
    stderr: context.stderr.text(),
  };
}

// A bare repository with one commit, to clone from
async function createRemote(name: string): Promise<string> {
  const { remote } = await createRepo(sandbox, path.join('sources', name));
  if (remote === undefined) {
    throw new Error('the fixture has no remote');
  }
  return remote;
}

async function createClone(name: string, origin?: string): Promise<string> {
  const { path: repoPath } = await createRepo(
    sandbox,
    path.join('root', name),
    { remote: false },
  );
  if (origin !== undefined) {
    await git(repoPath, 'remote', 'add', 'origin', origin);
  }
  return repoPath;
}

describe('harvest: options', { timeout: 60_000 }, () => {
  it.each([
    [[], "at least one '--github' or '--gitlab' is required"],
    [
      ['--github', 'https://github.com'],
      "option '--github' expects a host name, got 'https://github.com'",
    ],
    [['--gitlab', ' '], "option '--gitlab' expects a host name, got ' '"],
    [
      ['--github', 'github.com', '-r', ''],
      "option '--root' requires a non-empty path",
    ],
    [
      ['--github', 'github.com', '-o', ' '],
      "option '--owner' requires a non-empty name",
    ],
    [
      ['--github', 'github.com', '-e', ''],
      "option '--exclude' requires a non-empty pattern",
    ],
  ])('rejects %j', async (args, message) => {
    const { exitCode, stderr, calls } = await harvest(args);
    expect(exitCode).toBe(2);
    expect(stderr).toContain(message);
    expect(calls).toEqual([]);
  });

  it('refuses a root inside a working tree, even one that does not exist', async () => {
    const { path: repoPath } = await createRepo(sandbox, 'project', {
      remote: false,
    });
    const byDefault = await harvest(['--github', 'github.com'], {}, repoPath);
    const explicit = await harvest([
      '--github',
      'github.com',
      '-r',
      'project/a/b',
    ]);
    for (const { exitCode, stderr, calls } of [byDefault, explicit]) {
      expect(exitCode).toBe(1);
      expect(stderr).toContain('it is inside the repository');
      expect(calls).toEqual([]);
    }
  });
});

describe('harvest: clone and pull', { timeout: 60_000 }, () => {
  it('clones the missing repositories over SSH, creating the root', async () => {
    const remote = await createRemote('api');
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root'],
      { gh: fakeGh({ me: [githubRepo('me/api', { sshUrl: remote })] }) },
    );
    expect(stdout).toContain('1 repo(s) to clone : me/api\n');
    expect(stdout).toContain('1 repo(s) cloned, 0 repo(s) pulled.');
    expect(exitCode).toBe(0);
    expect(await readdir(path.join(root, 'api'))).toContain('README.md');
  });

  it('clones over HTTPS with --https, into the current folder by default', async () => {
    const remote = await createRemote('api');
    const { exitCode } = await harvest(
      ['--gitlab', 'git.example.com', '--https'],
      {
        glab: fakeGlab([
          gitlabProject('acme/api', 'group', { http_url_to_repo: remote }),
        ]),
      },
    );
    expect(exitCode).toBe(0);
    expect(await readdir(sandbox.workspace)).toContain('api');
  });

  it('pulls an existing clone, and fails one that has diverged', async () => {
    const remote = await createRemote('api');
    const gh = fakeGh({ me: [githubRepo('me/api', { sshUrl: remote })] });
    const args = ['--github', 'github.com', '-r', 'root'];
    await harvest(args, { gh });
    await pushFromElsewhere(sandbox, remote, 'new.txt');

    const pulled = await harvest(args, { gh });
    expect(pulled.exitCode).toBe(0);
    expect(pulled.stdout).toContain('0 repo(s) cloned, 1 repo(s) pulled.');
    const clone = path.join(root, 'api');
    expect(await readdir(clone)).toContain('new.txt');

    await git(clone, 'commit', '--allow-empty', '-m', 'local');
    await pushFromElsewhere(sandbox, remote, 'newer.txt');
    const diverged = await harvest(args, { gh });
    expect(diverged.exitCode).toBe(1);
    expect(diverged.stdout).toContain('git pull failed in me/api.');
    expect(diverged.stdout).toContain('1 repo(s) failed : me/api');
  });

  it('goes on after a failed clone', async () => {
    const remote = await createRemote('b');
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root'],
      {
        gh: fakeGh({
          me: [
            githubRepo('me/a', { sshUrl: path.join(sandbox.root, 'missing') }),
            githubRepo('me/b', { sshUrl: remote }),
          ],
        }),
      },
    );
    expect(exitCode).toBe(1);
    expect(stdout).toContain('git clone failed in me/a.');
    expect(await readdir(root)).toEqual(['b']);
  });

  it('changes nothing with --dry-run', async () => {
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root', '-d'],
      { gh: fakeGh({ me: [githubRepo('me/api')] }) },
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain('1 repo(s) to clone : me/api\n');
    expect(stdout).toContain('Dry run: nothing was changed.');
    expect(await readdir(sandbox.workspace)).toEqual([]);
  });
});

describe('harvest: existing folders', { timeout: 60_000 }, () => {
  it('pulls only the clones of the expected repository', async () => {
    await createClone('https', 'https://user:secret@GitHub.com/me/https');
    await createClone('other', 'https://user:secret@github.com/you/other.git');
    await createClone('orphan');
    const optedOut = await createClone('quiet', 'git@github.com:me/quiet.git');
    await writeFile(path.join(optedOut, '.nogitautomation'), '');
    await mkdir(path.join(root, 'plain'));

    const names = ['https', 'orphan', 'other', 'plain', 'quiet'];
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root', '-d'],
      { gh: fakeGh({ me: names.map((name) => githubRepo(`me/${name}`)) }) },
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain('0 repo(s) to clone : \n');
    expect(stdout).toContain('1 repo(s) to pull : me/https\n');
    expect(stdout).toContain('1 repo(s) skipped : me/quiet\n');
    expect(stdout).toContain(
      `me/orphan ignored : ${path.join(root, 'orphan')} has no origin\n`,
    );
    expect(stdout).toContain(
      `me/other ignored : the origin of ${path.join(root, 'other')} is github.com/you/other\n`,
    );
    expect(stdout).toContain(
      `me/plain ignored : ${path.join(root, 'plain')} exists and is not a repository\n`,
    );
    expect(stdout).not.toContain('secret');
  });
});

describe('harvest: filters', { timeout: 60_000 }, () => {
  const gh = fakeGh({
    me: [
      githubRepo('me/.github'),
      githubRepo('me/api'),
      githubRepo('me/old', { isArchived: true }),
      githubRepo('me/fork', { isFork: true }),
      githubRepo('me/void', { isEmpty: true }),
    ],
    acme: [githubRepo('acme/API'), githubRepo('acme/web')],
  });
  const args = ['--github', 'github.com', '-r', 'root', '-d'];

  it('leaves repositories out by default, one line per reason', async () => {
    const { exitCode, stdout } = await harvest(args, { gh });
    expect(exitCode).toBe(0);
    expect(stdout).toContain('1 repo(s) excluded : me/.github\n');
    expect(stdout).toContain('1 repo(s) archived : me/old\n');
    expect(stdout).toContain('1 repo(s) forked : me/fork\n');
    expect(stdout).toContain('1 repo(s) empty : me/void\n');
    expect(stdout).toContain(
      'acme/API ignored : name already taken by me/api\n',
    );
    expect(stdout).toContain('2 repo(s) to clone : me/api, acme/web\n');
  });

  it('includes archives and forks on demand, and replaces the default exclusion', async () => {
    const { stdout } = await harvest(
      [...args, '--archived', '--forks', '-e', 'ACME/*'],
      { gh },
    );
    expect(stdout).toContain('2 repo(s) excluded : acme/API, acme/web\n');
    expect(stdout).toContain(
      '4 repo(s) to clone : me/.github, me/api, me/fork, me/old\n',
    );
  });

  it('keeps the given owners only, and reports the ones without repository', async () => {
    const { stdout, calls } = await harvest(
      [...args, '-o', 'Acme', '-o', 'nobody'],
      { gh },
    );
    expect(stdout).toContain('1 owner(s) without repo : nobody\n');
    expect(stdout).toContain('2 repo(s) to clone : acme/API, acme/web\n');
    // login, organizations, acme: the account itself is not listed
    expect(calls).toHaveLength(3);
  });
});

describe('harvest: GitLab', { timeout: 60_000 }, () => {
  const glab = fakeGlab([
    gitlabProject('acme/team/web', 'group'),
    gitlabProject('acmeother/tool', 'group'),
    gitlabProject('me/notes', 'user'),
    gitlabProject('someone/private', 'user'),
    gitlabProject('acme/gone', 'group', {
      marked_for_deletion_on: '2026-12-01',
    }),
    gitlabProject('acme/fork', 'group', { forked_from_project: { id: 1 } }),
  ]);
  const args = ['--gitlab', 'Git.example.com', '-r', 'root', '-d'];

  it('lists the account first, then the groups, without the projects of others', async () => {
    const { stdout, calls } = await harvest(args, { glab });
    expect(stdout).toContain(
      '3 repo(s) to clone : me/notes, acme/team/web, acmeother/tool\n',
    );
    expect(stdout).toContain('1 repo(s) pending deletion : acme/gone\n');
    expect(stdout).toContain('1 repo(s) forked : acme/fork\n');
    expect(stdout).not.toContain('someone/private');
    for (const call of calls) {
      expect(call).toContain('git.example.com');
    }
  });

  it('covers the subgroups of an owner', async () => {
    const { stdout } = await harvest([...args, '-o', 'acme'], { glab });
    expect(stdout).toContain('1 repo(s) to clone : acme/team/web\n');
  });
});

describe('harvest: listing failures', { timeout: 60_000 }, () => {
  it('processes the other hosts and exits with 1', async () => {
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '--gitlab', 'gitlab.com', '-r', 'root', '-d'],
      { glab: fakeGlab([gitlabProject('acme/web', 'group')]) },
    );
    expect(exitCode).toBe(1);
    expect(stdout).toContain(
      "Cannot list github.com: cannot run 'gh': not found in PATH\n",
    );
    expect(stdout).toContain('1 repo(s) to clone : acme/web\n');
    expect(stdout).toContain('1 host(s) not fully listed : github.com\n');
  });

  it('processes the other owners when an organization fails', async () => {
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root', '-d'],
      { gh: fakeGh({ me: [githubRepo('me/api')], acme: 'SAML required' }) },
    );
    expect(exitCode).toBe(1);
    expect(stdout).toContain('Cannot list acme on github.com: SAML required\n');
    expect(stdout).toContain('1 repo(s) to clone : me/api\n');
  });

  it.each(['acme/..', 'acme/a\\b', 'acme/C:x'])(
    'refuses the repository name %s',
    async (fullName) => {
      const { exitCode, stdout } = await harvest(
        ['--gitlab', 'gitlab.com', '-r', 'root'],
        { glab: fakeGlab([gitlabProject(fullName, 'group')]) },
      );
      expect(exitCode).toBe(1);
      expect(stdout).toContain('unexpected output of glab');
      expect(stdout).toContain('0 repo(s) to clone');
    },
  );

  it('stops on an interruption', async () => {
    const { exitCode, stdout } = await harvest(
      ['--github', 'github.com', '-r', 'root'],
      {
        gh: () => {
          throw new InterruptedError();
        },
      },
    );
    expect(exitCode).toBe(130);
    expect(stdout).toContain('Interrupted. Aborting harvest.');
  });
});

describe('harvest: remoteUrlKey', () => {
  it.each([
    'git@github.com:Acme/Api.git',
    'github.com:acme/api',
    'ssh://git@github.com:2222/acme/api.git',
    'https://github.com/acme/api/',
    'https://user:p@ss@github.com/acme/api.git',
  ])('gives the same key for %s', (url) => {
    expect(remoteUrlKey(url)).toBe('github.com/acme/api');
  });

  it.each(['C:\\repos\\api.git', 'C:/repos/api.git', '/srv/api.git', '../api'])(
    'gives none for %s',
    (url) => {
      expect(remoteUrlKey(url)).toBeUndefined();
    },
  );
});
