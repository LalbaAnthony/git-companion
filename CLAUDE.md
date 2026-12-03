# CLAUDE.md

## Project

`@lalba-anthony/git-companion` is an npm CLI that exposes several functions to play with Git. It is invoked as `npx @lalba-anthony/git-companion <function> [options]`. It is a CLI only: `package.json` has a `bin` and no `exports`, and nothing in `src/` is a public API.

The repository was bootstrapped from an older package by the same author. Leftovers from it were removed on 2026-10-20; anything else that looks foreign to a Git CLI is probably another leftover and must be flagged to the user (or removed).

The file layout and overall structure are intentional and must be kept. Extend it, do not reorganize it.

## Status

- Six functions are implemented: `crawl`, `ignore`, `acp`, `stray`, `unhooked` and `watch` (see [crawl decisions](#crawl-decisions), [ignore decisions](#ignore-decisions), [acp decisions](#acp-decisions), [stray decisions](#stray-decisions), [unhooked decisions](#unhooked-decisions) and [watch decisions](#watch-decisions)).
- The number of functions will grow, and every function has its own, different options.

## Commands

```sh
npm run lint        # eslint, type-aware on src/ and tests/
npm run lint:fix
npm run typecheck   # tsc with tsconfig.json: src/ + tests/, noEmit
npm test            # vitest run, tests/**/*.test.ts (~25 s: crawl, stray, unhooked and watch tests drive real git repositories)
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
src/utils/cli.ts              Cli (print, write, clear, questionText/List/Confirm) and shouldUseColors()
src/utils/process.ts          createProcessRunner(): capture() / run() of external programs, captureShell() of a command line
src/utils/repo.ts             Repo: git operations on a working copy
src/utils/message-command.ts  parseMessageCommand(), acceptedMessageCommand(), suggestMessage(), yesOption: the --message-command and --yes shared by crawl and acp
src/utils/conventional-commit.ts  conventionalCommitViolation(), checkMessageOption(), commitAnswerError(), noConventionalOption: the Conventional Commits check shared by crawl and acp
src/utils/discovery.ts        parseDiscoveryTargets(), discoverRepos(), scanRepos(), folderOption, repoNames(): the repository discovery and parallel scan shared by crawl, stray and unhooked
src/utils/concurrency.ts      mapConcurrently(): order-preserving map with a limit on the calls in progress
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
tests/fixtures/commands.ts    fake commands (alpha, beta-long-name), captureStream(), createContext(), writeNodeCommand()
tests/fixtures/git.ts         sandbox with an isolated git config, repo/remote factories
tests/fixtures/prompts.ts     answerInTurn() (inquirer's validation loop on the mocked input), anyValidate
tests/types/                  test-only types: commands.ts (CapturedStream, TestContext), git.ts (Sandbox, RepoFixture)
tests/commands/               crawl, ignore, acp, stray, unhooked, watch and registry tests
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
3. Add tests under `tests/commands/`, and the function to the Functions section of `docs/usage.md` (and to the README if relevant).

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

## crawl decisions

Every point below was decided by the user, including the ones that look odd; they are essential to the user's way of working. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Options: `-r/--repo <path>` and `-f/--folder <depth:path>` are repeatable and have no default; at least one of them is required. The depth prefix of `--folder` is mandatory, and a single depth per folder replaces any recursive flag (0 = direct children only). `-m/--default-message` defaults to `feat: various updates`; it is the suggestion of the commit question when no message command output is available, never an implicit fallback. It is trimmed, and must follow Conventional Commits unless `-n/--no-conventional` is given (see [Conventional Commits decisions](#conventional-commits-decisions)).
- `Cli` (`src/utils/cli.ts`) is the terminal utility of the whole repository, not of crawl only, with `print`, `clear`, `questionText`, `questionList` and `questionConfirm` (which defaults to no).
- Discovery (implemented once in `src/utils/discovery.ts`, shared with stray and unhooked): only a `.git` directory counts (worktrees and submodules are ignored); the crawled folder itself is added when it is a repository and its children are still explored; children are sorted case-insensitively; a repository among the children stops the descent; `.git` directories are never explored; a missing or unreadable folder, and a `--repo` path that is not a repository, are ignored silently; repositories are deduplicated by real path, first occurrence wins.
- Classification: a `.nogitautomation` file opts a repository out; a failing `git status` counts as dirty; a clean repository ahead of its upstream, or without upstream (detached HEAD included), goes to the push list.
- Push loop: the guarded pull call that never pulls in practice is intentional; a detached HEAD fails without a question; without a terminal and without `--yes`, a repository needing a commit message fails; the question always has a default answer (message command output, else `--default-message`); the answer is trimmed and validated inside the question (inquirer `validate`): a blank answer, only possible after discarding the suggestion with Backspace, shows `Commit message required.` even with `--no-conventional`, and an answer that does not follow Conventional Commits shows `Not a Conventional Commits message: <reason>`; the question stays open in both cases; `skip`, compared after the trim, leaves the repository untouched; a clean repository is pushed without a question; a branch without upstream is pushed with `git push -u origin <branch>`, so a repository without `origin` fails on every run.
- Message command: `-c/--message-command <command>` is optional, without default; an empty value is a usage error. It is implemented once in `src/utils/message-command.ts` and must stay strictly the same in crawl and acp. It is a generic command line run by `captureShell()` (system shell, `shell: true`) in the repository, only for a repository with uncommitted changes, only when a question can be asked, sequentially right before that question, after `Generating the commit message...` (info). Its stdout (CRLF to LF, trimmed, inner lines kept) becomes the default answer of the question (inquirer `prefill: 'tab'`: Enter accepts, Tab edits, typing replaces, Backspace discards it); its stderr is shown live. An exit code other than 0, an empty output or, without `--no-conventional`, an output that does not follow Conventional Commits prints `message command failed in <name>.` (warning) and `--default-message` is suggested instead: the repository does not fail. The function the user plugs in differs per machine: never name a specific one in code, docs or tests.
- `-y/--yes` (shared spec `yesOption` in `src/utils/message-command.ts`, strictly the same in crawl and acp) makes the message command the only source of truth: its output is committed as is, without question, so without a terminal too; `--default-message` and `skip` are unused. It requires `-c` (usage error `option '--yes' requires '--message-command'`). A failure of the command (same three cases) prints the same text as an error instead of a warning, nothing is committed, the repository fails and the run goes on. Nothing else is printed: the output of `git commit` shows the subject.
- Failures of pull/add/commit/push are reported as `<step> failed in <name>.` and the run goes on; it ends with `<N> repo(s) failed : <names>` and exit code 1. `git status -sb` and `git diff --shortstat` are informational only.
- Output: the exact messages and blank lines are part of the contract, including the space before the colons. Ctrl+C prints `Interrupted. Aborting sync.` and exits with 130. Colors follow the terminal, and a leading `~` is expanded.

## ignore decisions

Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Options: `-p/--pattern <pattern>` is repeatable and at least one is required. An empty value or a value containing CR or LF is a usage error, checked before anything is written. Patterns are not trimmed.
- Target: the `.gitignore` at `git rev-parse --show-toplevel` (linked worktrees and submodules included, unlike crawl's discovery), or in the current directory outside of a working tree. git missing from the PATH is an error (exit 1), not a fallback to the current directory.
- A missing file is created first (`Created <file>`). A creation failure prints `Failed to create <file> (<code>)` and stops with exit 1.
- A pattern is compared literally with whole lines, CRs ignored. When present: `'<pattern>' is already in <file>`, nothing written, exit 0.
- Appending always uses LF, even in a CRLF file; an unterminated last line gets an LF first.
- A read or write failure prints `Failed to write <file> (<code>)` and the next patterns are still processed; the run then ends with exit 1. An error without a system code surfaces as `unexpected error`.
- Output: every message goes to stdout through `Cli`, styled by outcome: `Created` info, `Added` success, already present warning, failures error. No `onInterrupt`: Ctrl+C prints the generic `Interrupted.`.

## acp decisions

Port of the user's `gacp` shell function (add/commit/push). The function is named `acp`, not `gacp`, because the user prefixes Git aliases with `g`: `gacp` would become `ggacp`. Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Options: `-m/--message <message>` and `-c/--message-command <command>` (the exact same option as crawl's, through `src/utils/message-command.ts`). Both optional and mutually exclusive (usage error). A blank `--message` is a usage error; `--message` is trimmed, then must follow Conventional Commits unless `-n/--no-conventional` is given (usage error, checked before the mutual exclusion). `-y/--yes`, the same option as crawl's, requires `-c` (usage error, checked after the mutual exclusion).
- Checks, in order, all through `Cli` on stdout with the texts of the original function: outside of a working tree `Not a git repository.` (exit 1); current directory not the root given by `git rev-parse --show-toplevel`, compared with `canonicalPath()`, `Not at repo root (<root>). Aborting.` (exit 1); clean working tree `Nothing to commit.` (warning, exit 0, no question, no message command, unpushed commits stay unpushed); detached HEAD `Detached HEAD. Aborting.` (exit 1).
- Message: `--message` is used without question, so acp works in pipelines. With `-c` and `-y`, `Generating the commit message...`, then the output is committed as is, without question and without terminal; a failure of the command prints `message command failed.` as an error and exits with 1 before `git add`. Otherwise, without a terminal, `Cannot ask for a commit message: stdin is not a terminal.` (exit 1) and the message command is not run. With `-c`: `Generating the commit message...`, then the question `Commit message` prefilled as in crawl; a failed command, or without `--no-conventional` an output that does not follow Conventional Commits, prints `message command failed.` (no repository name) and the question is asked without default. The answer is trimmed. Without `--no-conventional`, it is validated inside the question as in crawl: a blank answer shows `Commit message required.`, a non-conforming one `Not a Conventional Commits message: <reason>`, and the question stays open. With `--no-conventional`, the question has no validation and a blank answer prints `Commit message required. Aborting.` (exit 1).
- Steps: `git add .`, `git commit -m`, then `git push`, or `git push -u origin <branch>` without upstream (unlike the original function). The first failure prints `git add failed.`, `git commit failed.` or `git push failed.` (exit 1). Success prints `Committed and pushed.`.
- No `onInterrupt`: Ctrl+C prints the generic `Interrupted.`.

## stray decisions

Derived from a proof of concept of the user (a PowerShell script), whose behavior was not kept as is. It reports the repositories left on a production branch while other branches exist. Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- A separate function, not a part of crawl: crawl is unchanged. Discovery is exactly crawl's, through `src/utils/discovery.ts`, which must stay strictly the same in both: `-r/--repo <path>` and `-f/--folder <depth:path>`, repeatable, at least one required, same rules. The differences of the proof of concept (default to the current folder, unlimited depth, nested repositories, symlinks skipped, `.git` files, `node_modules` excluded) were rejected. A `.nogitautomation` file opts a repository out, and the opted-out repositories are listed as in crawl.
- `-b/--branch <name>`, repeatable: the watched branches. Given values replace the default `main` and `master` (they are not added to it). Each value is trimmed; a blank one is a usage error. A repository is a candidate when its current branch is watched; a detached HEAD never is.
- Each candidate runs `git fetch --all --prune` through `run()`: output visible, credential prompts allowed. A failing fetch prints `git fetch failed in <name>.` as a warning and the branches are checked as of the last fetch (exit code unchanged).
- Other branches: local and remote-tracking branches of every remote, remote name stripped (longest matching remote, since a remote name may contain `/`), symbolic refs (`origin/HEAD`) excluded, deduplicated, every branch except the current one (merged branches and other watched branches count), sorted case-insensitively.
- Output, through `Cli` on stdout, in crawl's style: `Crawling folders and scanning repos...` (white), `<N> repo(s) skipped : <names>` (warning, success if 0), `<N> repo(s) on a watched branch : <names>` (info), then for each candidate a blank-line block `Fetching <path>...` (white) and, when stray, `<name> is on <branch>, other branches : <list>` (warning); it ends with `<N> stray repo(s) : <names>` (warning) or `No stray repo.` (success). Being stray is not a failure: exit code 0.
- A failing `git branch --show-current` (while scanning), `git remote` or `git for-each-ref` prints `git <step> failed in <name>.` (error), the repository is not checked, the run goes on and ends with `<N> repo(s) failed : <names>` (error) and exit code 1.
- Ctrl+C prints `Interrupted. Aborting check.` (warning) and exits with 130.

## unhooked decisions

Reports the repositories that contain a hooks folder git does not use. Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Discovery is exactly crawl's, through `src/utils/discovery.ts`: `-r/--repo <path>` and `-f/--folder <depth:path>`, repeatable, at least one required, same rules. A `.nogitautomation` file opts a repository out, and the opted-out repositories are listed as in crawl.
- `-p/--path <path>`, repeatable (not `-h`, reserved for the help): the expected hooks folders, relative to each repository root. Given values replace the default `.githooks`. Each value is trimmed; a blank one is `option '--path' requires a non-empty path`, and an absolute path, a drive, a leading `~` or a path that leads out of the repository is `option '--path' expects a path inside the repository, got '<value>'` (usage errors).
- A repository has hooks when at least one expected folder exists in it as a directory, empty or not; the hooks themselves (names, executable bit) are not inspected. Values leading to the same folder count once.
- Its hooks are enabled when the folder printed by `git rev-parse --git-path hooks` (effective `core.hooksPath` of every configuration level, else `.git/hooks`) is one of the expected folders present, or is inside one of them (husky's `.husky/_` with `-p .husky`). A global `core.hooksPath` that points elsewhere makes the repository unhooked.
- `-x/--fix` runs `git config --local core.hooksPath <path>` in every unhooked repository, with the first expected folder present in `--path` order, written as given (trimmed, relative). Without it, nothing is written.
- Output, through `Cli` on stdout, in stray's style: `Crawling folders and scanning repos...` (white), `<N> repo(s) skipped : <names>` (warning, success if 0), `<N> repo(s) with hooks : <names>` (info), then after one blank line, for each unhooked repository, `<name> has <folders> but git uses <folder>` (warning, folders present in `--path` order, the folder exactly as git prints it) and with `--fix` `Enabled <path> in <name>.` (success). It ends with a single block, two blank lines above and one below, without blank lines inside: `<N> unhooked repo(s) : <names>` (warning) or `No unhooked repo.` (success); with `--fix` and at least one unhooked repository, `<N> repo(s) fixed : <names>` (success, warning if 0); `<N> repo(s) failed : <names>` (error) when a repository failed. Being unhooked is not a failure: exit code 0.
- A failing `git rev-parse` prints `git rev-parse failed in <name>.` (error) and the repository is not checked; a failing `git config` prints `git config failed in <name>.` (error) after the output of git. Both fail the repository, the run goes on and ends with exit code 1.
- Ctrl+C prints `Interrupted. Aborting check.` (warning) and exits with 130.

## watch decisions

Shows `git status -sb` of the current repository, refreshed until Ctrl+C. Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- It runs in a loop, so it must never run a command that modifies anything: `git --no-optional-locks status -sb` (a plain `git status` rewrites `.git/index` under `index.lock`), `git rev-parse --show-toplevel` and `git config --get-colorbool` only, and no fetch (ahead/behind are as of the last fetch).
- `-i/--interval <seconds>`, default `5`: trimmed, digits only, at least 1, else `option '--interval' expects a whole number of seconds of at least 1, got '<value>'` (usage error). The wait starts when the previous round ends: rounds never overlap.
- Checks, after the option values: stdout not a terminal is a `CommandError` (`cannot watch: stdout is not a terminal`, on stderr, exit 1); then acp's checks and texts, through `Cli` on stdout: `Not a git repository.` and `Not at repo root (<root>). Aborting.` (exit 1).
- Each round: git status is captured first, then `Cli.clear()` (which leaves a blank first line), the header `Every <N>s: git status -sb    <HH:MM:SS>` (info, local 24-hour time; it names `git status -sb`, not the real command line), a blank line, git's stdout, git's stderr on stderr. Output taller than the window piles up in the scrollback: accepted.
- git's colors: only when `context.colors` and `git config --get-colorbool color.status true` prints `true` (read once), passed as `-c color.status=always|never`.
- A failing `git status` draws the round as usual (header, git's error), then `git status failed.` (error) and exit 1: the watch stops, it does not retry.
- Ctrl+C prints a blank line and `Stopped watching.` (warning) below the last round, exit 130.

## Conventional Commits decisions

Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` lists the rules and their reasons in full.

- Implemented once in `src/utils/conventional-commit.ts` and used by every function that commits (crawl and acp); it must stay strictly the same in all of them. Validation only: the message is never built through guided questions.
- Only the messages the CLI passes to `git commit -m` are checked; the existing local commits that crawl or acp push are not.
- Rules: the blocking rules of `@commitlint/config-conventional`, reimplemented without a dependency, plus the blank line before the body that the specification requires. Header matched with the commitlint parser pattern `^(\w*)(?:\((.*)\))?!?: (.*)$` (scope free, possibly empty); no trailing whitespace on the header; type not empty, lowercase, from the fixed list `build chore ci docs feat fix perf refactor revert style test`; description not starting with an uppercase letter, with the real commitlint semantics (`feat: API rework` is refused, a description that does not start with a letter is not checked); no final `.` (`...` accepted); header at most 100 UTF-16 units; blank second line; other lines at most 100 units unless they contain an `http(s)://` URL. Footers are not checked. Only the first failing rule is reported, in that order, with its precise reason.
- Opt-out: `-n/--no-conventional` on every function that commits, through the shared spec `noConventionalOption`. No per-repository opt-out.
- An option value (`acp --message`, `crawl --default-message`) is trimmed, then checked: `option '--<name>' is not a Conventional Commits message: <reason>`, usage error. A message command output that does not conform is handled exactly like a failed command (same warning, same fallback). An answer is checked inside the question: `Not a Conventional Commits message: <reason>`, and the question stays open; a blank answer shows `Commit message required.`.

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
