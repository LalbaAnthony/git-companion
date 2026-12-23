# CLAUDE.md

## Project

`@lalba-anthony/git-companion` is an npm CLI that exposes several functions to play with Git. It is invoked as `npx @lalba-anthony/git-companion <function> [options]`. It is a CLI only: `package.json` has a `bin` and no `exports`, and nothing in `src/` is a public API.

The repository was bootstrapped from an older package by the same author. Leftovers from it were removed on 2026-10-20; anything else that looks foreign to a Git CLI is probably another leftover and must be flagged to the user (or removed).

The file layout and overall structure are intentional and must be kept. Extend it, do not reorganize it.

## Status

- Seven functions are implemented: `crawl`, `ignore`, `acp`, `stray`, `unhooked`, `watch` and `harvest` (see [crawl decisions](docs/decisions/crawl.md), [ignore decisions](docs/decisions/ignore.md), [acp decisions](docs/decisions/acp.md), [stray decisions](docs/decisions/stray.md), [unhooked decisions](docs/decisions/unhooked.md), [watch decisions](docs/decisions/watch.md) and [harvest decisions](docs/decisions/harvest.md)).
- The number of functions will grow, and every function has its own, different options.

## Commands

```sh
npm run lint        # eslint, type-aware on src/ and tests/
npm run lint:fix
npm run typecheck   # tsc with tsconfig.json: src/ + tests/, noEmit
npm test            # vitest run, tests/**/*.test.ts (~25 s: crawl, stray, unhooked, watch and harvest tests drive real git repositories)
npm run test:watch
npm run build       # tsc -p tsconfig.build.json: src/ -> dist/
npm run dev         # build in watch mode
```

CI (`.github/workflows/tests.inc.yml`) runs lint, typecheck, test, build on Ubuntu with the Node version of `.nvmrc`, in that order. Run the same sequence before declaring a change done.

## Environment

- Windows 11, PowerShell is the primary shell, Git Bash is available.
- Node 24 everywhere. `.nvmrc` (`24`) is the single source of the version: both workflows read it through `node-version-file`, and local version managers use it. `engines` is `>=24`. `@types/node` is kept on `^24`, so that an API newer than Node 24 fails to compile, and TypeScript targets `es2025`, which Node 24 runs entirely. Raising the floor means changing `.nvmrc`, `engines`, `@types/node` and possibly the ES target together.
- The workflows use `actions/checkout@v7` and `actions/setup-node@v7`, which run on Node 24.
- Inline `node -e "..."` and `rm -rf` commands are denied by the permission settings. Write probe scripts to a file in the scratchpad and run them with `node <file>` or `bash <file>`.
- The Bash tool environment sets `FORCE_COLOR=1`, so the CLI prints colors even through a pipe there. Use `env -u FORCE_COLOR` to see the plain output.

## Layout

```
src/cli.ts                    bin entry: builds the CommandContext, SIGINT -> abort, sets the exit code
src/main.ts                   main(): parse, dispatch, map errors to exit codes; never throws
src/index.ts                  parseCliArguments(argv, registry) -> CliArguments
src/help.ts                   general and per-function usage blocks
src/errors.ts                 GCError, UsageError (2), CommandError (1), AlreadyReportedError (1), InterruptedError (130)
src/version.ts                readPackageVersion(), reads ../package.json on demand
src/commands/index.ts         the registry: readonly Command[]
src/commands/define.ts        defineCommand(): typed declaration of a function
src/commands/crawl.ts         the crawl function
src/commands/ignore.ts        the ignore function
src/commands/acp.ts          the acp function
src/commands/stray.ts         the stray function
src/commands/unhooked.ts      the unhooked function
src/commands/watch.ts         the watch function
src/commands/harvest.ts       the harvest function
src/utils/cli.ts              Cli (print, write, clear, questionText/List/Confirm) and shouldUseColors()
src/utils/process.ts          createProcessRunner(): capture() / run() of external programs, captureShell() of a command line
src/utils/repo.ts             Repo: git operations on a working copy
src/utils/message-command.ts  parseMessageCommand(), suggestMessage(): the --message-command shared by crawl and acp; yesOption, acceptedMessageCommand(): the --yes of acp (crawl declares its own)
src/utils/conventional-commit.ts  conventionalCommitViolation(), checkMessageOption(), commitAnswerError(), noConventionalOption: the Conventional Commits check shared by crawl and acp
src/utils/discovery.ts        parseDiscoveryTargets(), discoverRepos(), scanRepos(), folderOption, repoNames(): the repository discovery and parallel scan shared by crawl, stray and unhooked
src/utils/concurrency.ts      mapConcurrently(): order-preserving map with a limit on the calls in progress
src/utils/hosting.ts          listHost(): repositories of a GitHub or GitLab host through gh and glab; remoteUrlKey(): origin comparison
src/utils/fs.ts               canonicalPath(), pathExists(), isDirectory(), isFile() (follow symlinks, false on error)
src/types/command.ts          Command, option specs, OptionValues, CommandContext, ProcessRunner, ProcessRunnerOptions
src/types/cli.ts              CliArguments (help | version | run), MainOptions, TokenizeConfig, Token, OptionToken
src/types/terminal.ts         Style, TextQuestionOptions, PromptContext
src/types/help.ts             HelpRow
src/types/discovery.ts        FolderToCrawl, DiscoveryTargets, ScannedRepo, RepoScan
src/types/repo.ts             StatusV2, WorkingCopyState
src/types/crawl.ts            PushReason, RepoToPush, Outcome, CommitSettings
src/types/stray.ts            WatchedRepo, CheckOutcome
src/types/unhooked.ts         HookedRepo, HooksOutcome, SummaryLine
src/types/harvest.ts          HostTarget, RemoteRepo, HostListing, RepoFilters, HarvestAction, HarvestEntry
tests/fixtures/commands.ts    fake commands (alpha, beta-long-name), captureStream(), createContext(), writeNodeCommand()
tests/fixtures/git.ts         sandbox with an isolated git config, repo/remote factories
tests/fixtures/prompts.ts     answerInTurn() (inquirer's validation loop on the mocked input), anyValidate
tests/types/                  test-only types: commands.ts (CapturedStream, TestContext), git.ts (Sandbox, RepoFixture)
tests/commands/               crawl, ignore, acp, stray, unhooked, watch, harvest and registry tests
tests/utils/                  Cli, process runner, concurrency and Conventional Commits tests
```

`docs/architecture.md` has the full module graph, the context, the interruption mechanics and the design decisions; `docs/usage.md` the user-facing contract, including the full crawl behavior; `docs/release.md` the release pipeline; `docs/git.md` the branching model.

In code a function of the CLI is called a command, because `function` is a reserved word. User-facing text (help, docs, error messages) says function.

## CLI contract

These rules were decided by the user. Do not change them without asking.

- The function name is the first argument. With no argument at all, the general help is printed on stdout with exit code 0.
- Functions take named options only (`--name value`, `--name=value`, `-n value`, grouped boolean shorts). Positional arguments and `--` are rejected. Lists are passed by repeating an option declared `multiple: true`.
- Option values are strings, string arrays (repeatable options) or booleans (from `node:util` `parseArgs`). A string option needs a value; a value starting with `-` must be inline (`--name=-x`). For a non-repeatable option, the last occurrence wins.
- `-h/--help` and `-v/--version` are global flags accepted only on their own. A global flag combined with a function (`-h crawl`) is a usage error. When both are given, `--help` wins.
- After a function, `-h/--help` prints that function's usage. `-v/--version` after a function is an unknown option.
- No function may declare `help`, `version`, `-h` or `-v` (enforced by `tests/commands/registry.test.ts`).
- An option belonging to another function is reported with the generic message `unknown option '--x' for '<function>'`, without naming its owner.
- Exit codes: 0 success, 1 failure (`CommandError`, `AlreadyReportedError`, or unexpected error printed as `unexpected error`), 2 usage error (message, then the usage block of the function it concerns, or the general one), 130 interrupted by the user in every function (the function's `onInterrupt()` message, or `Interrupted.` on stderr). `DEBUG=1` adds the stack trace on stderr.
- Colors: `FORCE_COLOR`, then `NO_COLOR` / `TERM=dumb`, then stdout is a TTY.

## Adding a function

1. Create `src/commands/<name>.ts` exporting `defineCommand({ name, summary, options, run, onInterrupt? })`. The option specs are inferred, so `run(options, context)` receives typed values: boolean, `readonly string[]` for `multiple: true`, `string` when a `default` is set, `string | undefined` otherwise. String options require a `valueName` for the help.
2. Append it to the array in `src/commands/index.ts`.
3. Add tests under `tests/commands/`, the function to the Functions section of `docs/usage.md` (and to the README if relevant), and the decisions of the user on it to `docs/decisions/<name>.md`, listed under [Decisions](#decisions).

Rules for a command:

- Print through `new Cli(context)`, run programs through `context.runner` (or `new Repo(path, context.runner)`), resolve paths against `context.cwd` and `~` against `context.homeDir`. Never touch `process.*` directly, so the command is testable through `main()` with `createContext()`.
- Check `context.interactive` before asking a question: `Cli` throws a `CommandError` when stdin is not a terminal.
- Convert and validate option values inside the command. Throw `new UsageError(message, '<name>')` for a bad value (exit 2, function usage printed), `CommandError` for a runtime failure (exit 1), `AlreadyReportedError` when the command printed the failure itself (exit 1, nothing more printed). Anything else surfaces as `unexpected error`.
- Names (functions and options) are kebab-case; shorts are a single letter, unique within the function.
- A function that walks repositories calls `discoverRepos()` then `scanRepos()`, which sets the `.nogitautomation` repositories aside and scans the others 8 at a time: a scan must not print or ask anything, and the results are reported afterwards in discovery order. Starting a process costs about 250 ms on the user's machine, far more than the walk (85 ms for 90 repositories), so speed comes from fewer git processes and the parallel scan, not from caching the discovery.

## Code conventions

- ESM, TypeScript strict with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly` (no enums, namespaces or parameter properties; `#private` fields are fine). Relative imports use the `.js` extension.
- Type-only imports are separate `import type` statements. Exported functions in `src/` have explicit return types.
- Every `type` alias and `interface`, exported or not, is declared under `src/types/`, one file per domain (no barrel `index.ts`); test-only types go in `tests/types/`. Type files hold declarations only and never derive a type from a value of the project (`typeof`, `keyof typeof`): declare a union and check the runtime constant with `satisfies`, as `styles` does with `Style`. The parseArgs token types are the one derivation, from `typeof parseArgs` of `node:util`, because `@types/node` does not export them. The tsconfig is intentional and is not aligned on the typescript-strict skill.
- ESLint runs `strictTypeChecked` + `stylisticTypeChecked` on `src/` and `tests/`. In tests, mock async functions with `() => Promise.resolve()` / `() => Promise.reject(error)` rather than `async` arrows without `await` or empty bodies. Static-only classes are rejected (`no-extraneous-class`): use instances or plain functions.
- Two tsconfigs: `tsconfig.json` (src + tests, `noEmit`, used by typecheck, the IDE and ESLint) and `tsconfig.build.json` (extends it, `rootDir: src`, `outDir: dist`, source maps). Compiler options live in `tsconfig.json`; only emit options go in the build config.
- Tests use vitest with explicit imports from `vitest`. Test the dispatch through `main()` with `createContext()`; do not spawn the built CLI. A file that mocks a module (`vi.mock('@inquirer/prompts')`) calls `vi.clearAllMocks()` in `beforeEach`: `restoreMocks` does not reset their calls.
- Tests that need git use `createSandbox()` from `tests/fixtures/git.ts`: it stubs `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM` and `GIT_TERMINAL_PROMPT` so that the user's git settings never apply, and `GIT_CEILING_DIRECTORIES` so that the workspace is outside of any working tree even when the temporary directory is inside one (`unstubEnvs` is on in `vitest.config.ts`).
- Comments are sparse and explain why, not what.
- Single runtime dependency: `@inquirer/prompts` (chosen by the user). Adding another one is a decision for the user.

## Decisions

The decisions of the user on each function, and on the Conventional Commits check shared by the functions that commit, live in `docs/decisions/`. Every point in them was decided by the user: do not change any of them without asking. They are not loaded automatically: read the matching file before changing a function, its tests, its help or its docs.

- `docs/decisions/crawl.md`: crawl, plus the repository-wide `Cli` utility, the discovery and the message command, which crawl defined for every function.
- `docs/decisions/ignore.md`: ignore.
- `docs/decisions/acp.md`: acp.
- `docs/decisions/stray.md`: stray.
- `docs/decisions/unhooked.md`: unhooked.
- `docs/decisions/watch.md`: watch.
- `docs/decisions/harvest.md`: harvest.
- `docs/decisions/conventional-commits.md`: the Conventional Commits check of crawl and acp.

A shared module carries the decisions of every function that uses it: read all of their files before changing it. `src/utils/discovery.ts`: crawl, stray, unhooked. `src/utils/message-command.ts`: crawl, acp. `src/utils/conventional-commit.ts`: conventional-commits, crawl, acp. `src/utils/cli.ts`: all of them, since every output text is part of a contract.

## Git and release

- `main` is production, `develop` is the working branch (created on 2026-10-20). Branch prefixes: `feat/`, `fix/`, `ref/`, `docs/`, `test/`. Commits follow Conventional Commits.
- A push to `main` runs `release.flow.yml`: semantic-release publishes to npm when a releasing commit (`feat`, `fix`, `perf`, breaking change) is present. Never push to `main` without explicit approval.
- Pushes and pull requests on `develop` run `ci.flow.yml` (verification only).
- `package-lock.json` must be committed: CI uses `npm ci` and the npm cache of `actions/setup-node`.
- Do not commit or push unless the user asks.

## Known open points

- `npm audit` reports a high-severity `braces` advisory through the semantic-release devDependencies. No patched version exists and nothing published is affected; accepted as is.
- Source maps in `dist/` reference `src/*.ts`, which is not published (`files` only lists `dist`). Undecided: `inlineSources`, or drop `sourceMap`.

## Working with the user

- The user writes in French: answer in French. Code, comments and docs are in English.
- When an implementation decision is uncertain, ask before going on, and keep asking until no doubt remains. For ports of the user's scripts, never assume an intention: ask.
