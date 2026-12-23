# Architecture

The package is a CLI only: `package.json` exposes a `bin` and no `exports`, so nothing in `src/` is a public API. Its only runtime dependency is `@inquirer/prompts`, for the interactive questions.

## Modules

```
src/cli.ts                 entry point (bin): builds the CommandContext from the process, wires Ctrl+C
src/main.ts                main(): parse, dispatch, map errors to exit codes; never throws
src/index.ts               parseCliArguments(): argv + registry -> CliArguments
src/help.ts                general and per-function usage blocks
src/errors.ts              GCError and its subclasses, with their exit codes
src/version.ts             reads the version from package.json on demand
src/commands/index.ts      the registry: every function exposed by the CLI
src/commands/define.ts     defineCommand(): typed declaration of a function
src/commands/<name>.ts     one file per function (crawl.ts, ignore.ts, acp.ts, stray.ts, unhooked.ts, watch.ts, harvest.ts)
src/utils/cli.ts           Cli: styled output and questions; shouldUseColors()
src/utils/process.ts       createProcessRunner(): runs external programs (git, user command lines)
src/utils/repo.ts          Repo: a Git working copy driven through the git executable
src/utils/message-command.ts  --message-command, shared by crawl and acp: validation, run, output; the --yes of acp
src/utils/conventional-commit.ts  Conventional Commits check and --no-conventional, shared by crawl and acp
src/utils/discovery.ts     --repo / --folder parsing, repository walk and deduplication, opt-out and parallel scan, shared by crawl, stray and unhooked
src/utils/concurrency.ts   mapConcurrently(): order-preserving map with a limit on the calls in progress
src/utils/hosting.ts       listHost(): repositories of a GitHub or GitLab host, through gh and glab; remoteUrlKey()
src/utils/fs.ts            canonicalPath(), pathExists(), isDirectory(), isFile()
src/types/command.ts       Command, option specs, CommandContext, ProcessRunner, ProcessRunnerOptions
src/types/cli.ts           CliArguments, MainOptions, the parseArgs tokens (TokenizeConfig, Token, OptionToken)
src/types/terminal.ts      Style, TextQuestionOptions, PromptContext of utils/cli.ts
src/types/help.ts          HelpRow
src/types/discovery.ts     FolderToCrawl, DiscoveryTargets, ScannedRepo, RepoScan
src/types/repo.ts          StatusV2, WorkingCopyState of utils/repo.ts
src/types/crawl.ts         the types of the crawl function
src/types/stray.ts         the types of the stray function
src/types/unhooked.ts      the types of the unhooked function
src/types/harvest.ts       the types of the harvest function and of utils/hosting.ts
tests/types/               the test-only types of the fixtures (commands.ts, git.ts)
```

Every `type` alias and `interface` is declared under `src/types/`, one file per domain, and imported with `import type`; test-only types live in `tests/types/`. A type file holds no runtime code and does not derive a type from a value of the project: `Style` is a union that the `styles` constant `satisfies`. The parseArgs tokens are derived from `typeof parseArgs`, because `@types/node` does not export their types.

```
cli.ts -> main.ts -> index.ts -> errors.ts
                  -> help.ts
                  -> version.ts
cli.ts -> utils/process.ts, utils/cli.ts (shouldUseColors)
cli.ts -> commands/index.ts -> commands/<name>.ts -> commands/define.ts
                                                  -> utils/cli.ts, utils/repo.ts -> utils/fs.ts
                                                  -> utils/message-command.ts (crawl, acp) -> utils/conventional-commit.ts
                                                  -> utils/conventional-commit.ts (crawl, acp)
                                                  -> utils/discovery.ts (crawl, stray, unhooked) -> utils/repo.ts, utils/fs.ts, utils/concurrency.ts
                                                  -> utils/fs.ts (unhooked, acp, watch, harvest)
                                                  -> utils/hosting.ts (harvest) -> utils/concurrency.ts, utils/discovery.ts
                                                  -> utils/concurrency.ts, utils/discovery.ts (harvest: resolvePath() only)
```

In code, a function of the CLI is called a command, because `function` is a reserved word. User-facing text says function.

## Flow

1. `cli.ts` builds the `CommandContext` (see below), installs a `SIGINT` listener that aborts the context signal with an `InterruptedError`, and calls `main()` with `process.argv.slice(2)`, the registry and the `DEBUG` flag.
2. `parseCliArguments()` returns one of `help` (general or for a function), `version`, or `run` with the command and its typed option values. Every argument problem is thrown as a `UsageError`.
3. `main()` prints the help or the version, or awaits `command.run(options, context)`, racing it against the context signal.
4. Errors are caught in `main()`:
   - `InterruptedError` (130): the function's `onInterrupt(context)` prints its message, or `Interrupted.` goes to stderr.
   - `AlreadyReportedError` (1): the function already printed the failure; nothing else is printed.
   - Any other `GCError`: its message, plus the usage block for a `UsageError` (2) or nothing for a `CommandError` (1).
   - Anything else: `unexpected error`, exit code 1. `DEBUG=1` adds the stack trace.
5. `cli.ts` sets `process.exitCode`. After an interruption it calls `process.exit()` instead, so that work a function still has in flight cannot go on.

## CommandContext

| Field         | Content                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `cwd`         | Directory the paths given on the command line are resolved against.                                        |
| `homeDir`     | Target of a leading `~`.                                                                                    |
| `stdin`       | Input of the questions.                                                                                     |
| `stdout`      | Output of the function and of the questions.                                                               |
| `stderr`      | Errors printed by `main()`.                                                                                 |
| `interactive` | stdin is a terminal: questions can be asked.                                                                |
| `stdoutIsTerminal` | stdout is a terminal: the screen can be cleared and redrawn (watch).                                  |
| `colors`      | ANSI styles are written to stdout: `FORCE_COLOR`, then `NO_COLOR` and `TERM=dumb`, then whether stdout is a terminal. |
| `signal`      | Aborted with an `InterruptedError` on Ctrl+C.                                                               |
| `runner`      | `ProcessRunner`: `capture()` collects the output of a command, `run()` lets it reach the user, `captureShell()` runs a command line through the system shell, collecting its stdout and letting its stderr reach the user. |

In the CLI, `runner.run()` inherits the terminal, so that git keeps its colors, its progress output and its credential prompts; `runner.captureShell()` inherits stderr only. Tests build the runner with an `output` option instead, which forwards the child output to captured streams.

## Interruption

Ctrl+C reaches the CLI in three ways, all ending with exit code 130:

- During a question, the terminal is in raw mode: `@inquirer/prompts` rejects with `ExitPromptError`, which `Cli` turns into an `InterruptedError`.
- During a child process, the terminal delivers `SIGINT` to the child too. A child that dies from it (signal `SIGINT`, or exit status `0xC000013A` on Windows) makes the runner reject with an `InterruptedError`.
- Anywhere else, the `SIGINT` listener aborts the context signal: the runner kills every running child (several during a parallel scan) and refuses to start a new one, a pending question is aborted, and `main()` stops waiting for the function.

## Adding a function

1. Create `src/commands/<name>.ts`:

```ts
import { defineCommand } from './define.js';

export const example = defineCommand({
  name: 'example',
  summary: 'One line shown in the general help',
  options: {
    root: { type: 'string', short: 'r', valueName: 'path', description: 'Root directory' },
    depth: { type: 'string', valueName: 'n', description: 'Maximum depth', default: '3' },
    tag: { type: 'string', short: 't', multiple: true, valueName: 'name', description: 'Tag to apply' },
    quiet: { type: 'boolean', short: 'q', description: 'Less output' },
  },
  async run(options, context) {
    // options: { root: string | undefined; depth: string; tag: readonly string[]; quiet: boolean }
  },
  onInterrupt(context) {
    // Optional: message printed on Ctrl+C instead of 'Interrupted.'
  },
});
```

2. Add it to the array in `src/commands/index.ts`.
3. Add its tests under `tests/commands/`, and its entry in the Functions section of [usage.md](usage.md).

`tests/commands/registry.test.ts` checks every registered function: unique kebab-case names, no reserved option (`help`, `version`, `-h`, `-v`), kebab-case option names, unique single-character shorts.

Option values are strings, string arrays (`multiple: true`) or booleans, as `node:util` `parseArgs` produces them. Converting and validating a value (an integer, a path that must exist) belongs to the command: it throws `new UsageError(message, '<name>')` for a bad value, so the function usage is printed, `CommandError` for a failure at run time, and `AlreadyReportedError` when it has printed the failure itself.

A command writes through `new Cli(context)` (or `context.stdout`), runs programs through `context.runner` (or `new Repo(path, context.runner)`), and resolves paths against `context.cwd`. It never touches `process`, so it is tested by calling `main()` with the context built by `tests/fixtures/commands.ts`.

## Design decisions

- Static registry. Functions are listed explicitly in `src/commands/index.ts` instead of being discovered on disk: names stay typed, the help is generated from the registry, and nothing depends on the layout of `dist/`.
- Named options only. A function takes no positional argument, so the order of its arguments never matters and a stray word is always an error. A list is passed by repeating an option declared `multiple: true`.
- Strict separation of global and function arguments. Global flags are only valid on their own, and a function only sees its own options plus `--help`. An option borrowed from another function is an unknown option.
- Own validation on top of `parseArgs`. `parseArgs` runs with `strict: false` and `tokens: true`; `src/index.ts` walks the tokens and reports every problem as a `UsageError` with a uniform message, instead of the raw `ERR_PARSE_ARGS_*` text.
- `main()` is separate from `cli.ts`, so the whole dispatch, including exit codes, output streams and interruptions, is tested without spawning the CLI.
- `readPackageVersion()` throws when `package.json` has no string `version`: a broken manifest is a packaging bug, not something to hide behind a placeholder.
- Prompt errors are recognized by name (`ExitPromptError`, `AbortPromptError`): their classes live in `@inquirer/core`, which is not a direct dependency.
- The message command (`--message-command` of crawl and acp, implemented once in `src/utils/message-command.ts`) is a command line run through the system shell, not an executable with arguments: a function defined in a shell profile is not an executable, so the user picks the shell that defines it. `captureShell()` passes the line alone to `spawn` with `shell: true`, since passing arguments along with `shell` is deprecated by Node.js. The function plugged in differs per machine, so the code, the docs and the tests never name one. With `--yes`, the command is the only source of the message: no question, so no terminal is needed, and a failure of the command fails the repository (crawl) or the function (acp) instead of falling back on a question. acp declares the spec `yesOption` of the same module, which requires `--message-command`; crawl declares its own `--yes`, which also skips the push confirmation of the clean repositories and is accepted without `--message-command`.
- The Conventional Commits check (`src/utils/conventional-commit.ts`, shared by crawl and acp) reimplements the blocking rules of `@commitlint/config-conventional` instead of running commitlint, which would add runtime dependencies. Its `subject-case` rule refuses the sentence, start, pascal and upper cases; each of them leaves the first letter unchanged by `toUpperCase()`, which is the sentence case test, so only that test is implemented. The module also exports the `--no-conventional` option spec, so that every function declares it identically. The check of an answer runs inside the question (inquirer `validate`), which keeps the question open on a refused answer.
- Repository discovery (`src/utils/discovery.ts`) is shared by every function that walks repositories (crawl, stray, unhooked), so that they find exactly the same repositories: `--repo` and `--folder` parsing, the walk and the deduplication by real path. The module exports the `--folder` option spec, so that every function declares it identically; `--repo` is declared by each function, because its description names what the function does with the repository. The `.nogitautomation` opt-out is not applied by the walk but by `scanRepos()`, which every such function calls on the discovered repositories.
- The scan that follows the discovery runs in parallel, 8 repositories at a time (`scanRepos()`, through `mapConcurrently()`), and uses as few git processes as possible: the walk itself only reads the file system and takes milliseconds, while starting a process costs about 250 ms on some Windows machines, so the scan dominated the run (110 s for 90 repositories, sequential). A scan prints nothing; each function reports the results afterwards in discovery order, so the output does not depend on the order in which the scans finish. After a failure (an interruption, git missing from the PATH) no new scan starts and the running ones are awaited before the error propagates. crawl classifies a repository with a single `git status --porcelain=v2 --branch --ahead-behind` (`Repo.workingCopyState()`) instead of `git status`, `git rev-parse @{u}` and `git rev-list @{u}..HEAD`, with the same results: a detached HEAD never has an upstream even when git status prints the one of the branch it was detached from, an upstream branch that no longer exists counts as no upstream, and only a branch without any commit needs an extra `git rev-parse @{u}`. unhooked reads `git rev-parse --git-path hooks` during the scan rather than in its sequential check loop. The steps whose output the user reads (pull, push, fetch, `git config`) stay sequential. A cache of the discovered repositories was considered and rejected: it would save the walk only, under 0.1% of the run.
- unhooked asks git for the folder it runs the hooks from (`git rev-parse --git-path hooks`) instead of reading `core.hooksPath`: git resolves the configuration levels, the `~` expansion and the `.git/hooks` default itself, so the function judges what git actually does. That folder is compared with each expected folder twice, as written (which works for a hooks folder that does not exist, such as an uninstalled `.husky/_`), then with symbolic links resolved.
- watch runs in a loop, so it runs read-only git commands only: `git --no-optional-locks status -sb` (`Repo.shortStatus()`), since a plain `git status` refreshes `.git/index` under `index.lock` and can make a git command run alongside fail, and no fetch. Its output is captured rather than inherited, so that the screen is cleared only once git is done (starting git costs about 250 ms on some Windows machines, a visible blank on every round); git then sees a pipe and drops its colors, so watch passes `-c color.status=always` when the CLI uses colors and `git config --get-colorbool color.status true` says git would color a terminal. The wait between rounds is split into delays below 2^31 ms, beyond which `setTimeout()` fires at once and would turn a huge `--interval` into a busy loop.
- harvest lists the hosts through `gh api graphql` and `glab api` (`src/utils/hosting.ts`), always with an explicit `--hostname`, so that the repository of the current directory never selects the host. On GitHub it uses GraphQL rather than REST, because only GraphQL tells whether a repository is empty; each page goes through `--jq '... | tojson'`, which keeps one object per line whatever the number of pages. On GitLab it uses `--output ndjson` for the same reason. The output is validated before use: a repository name becomes a folder, so a name that would lead out of the root is refused. Only a `CommandError` (CLI missing, non-zero exit, unexpected output) is reported and survived; an interruption propagates. An existing clone is matched by the host and path of its raw `remote.origin.url`, and that key is printed instead of the URL, which may contain a password.
