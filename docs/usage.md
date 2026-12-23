# Usage

```sh
npx @lalba-anthony/git-companion <function> [options]
npx @lalba-anthony/git-companion <function> --help
npx @lalba-anthony/git-companion --help
npx @lalba-anthony/git-companion --version
```

Running the CLI without any argument prints the general help, like `--help`. Node.js 24 or later and `git` in the `PATH` are required. [harvest](#harvest) also needs `gh` or `glab`.

## From a clone

The CLI also runs from a clone of the repository, without `npx`. It still needs the dependencies that `npx` would download: TypeScript (a development dependency) for the build, and `@inquirer/prompts`, which is loaded on every run, `--help` included.

```sh
npm ci                                  # downloads the dependencies of package-lock.json
npm run build                           # compiles src/ into dist/
node dist/cli.js <function> [options]
```

`node dist/cli.js` replaces `npx @lalba-anthony/git-companion` in every example of this page. Once the install and the build are done, no network access is needed.

Without network access:

- `npm ci --offline` installs from the npm cache only, and fails with `ENOTCACHED` when a package is missing from it. The cache has them when this project, or another one using the same versions, was installed on the machine before.
- Otherwise, run `npm ci` and `npm run build` on a machine with network access, then copy the folder, `dist/` and `node_modules/` included. The runtime dependencies are plain JavaScript, so the copy runs on any OS. The development dependencies include platform-specific binaries: building or testing on another OS needs a new `npm ci`.

To call it as `git-companion` from any directory:

- `npm link`, run in the clone after the install, adds a global `git-companion` command that points to the clone, so a new `npm run build` is picked up without linking again. `npm unlink -g @lalba-anthony/git-companion` removes it.
- Or define a shell function, for instance in the PowerShell profile: `function git-companion { node C:\path\to\git-companion\dist\cli.js @args }`.

## Functions

| Function   | Purpose                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `crawl`    | Find Git repositories, commit and push the ones that need it, pull the others.       |
| `ignore`   | Add patterns to the `.gitignore` of the current repository.                          |
| `acp`      | Add, commit and push every change of the current repository.                         |
| `stray`    | Report the repositories on a watched branch while other branches exist.              |
| `unhooked` | Report the repositories that contain a hooks folder that git does not use.           |
| `watch`    | Show `git status -sb` of the current repository, refreshed until Ctrl+C, read-only.  |
| `harvest`  | Clone every repository of GitHub and GitLab accounts, pull the ones already cloned.  |

### crawl

```sh
npx @lalba-anthony/git-companion crawl -r ~/.claude -f 0:~/projects -f 2:~/Desktop/Projets
```

| Option                          | Effect                                                                                                                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-r`, `--repo <path>`           | Repository to sync. Repeatable. A path that is not a repository is ignored.                                                                                                                                                                                             |
| `-f`, `--folder <depth:path>`   | Folder searched for repositories. Repeatable. The depth prefix is required: `0` checks the direct children only, `N` goes `N` levels below.                                                                                                                             |
| `-m`, `--default-message <msg>` | Commit message suggested in the question when no message command output is available. Default: `feat: various updates`. Surrounding blanks are removed; a blank value, or a value that does not follow [Conventional Commits](#conventional-commits), is a usage error. |
| `-c`, `--message-command <cmd>` | Command line run in each repository to commit; its output is suggested as the commit message. No default.                                                                                                                                                               |
| `-y`, `--yes`                   | Push the repositories without uncommitted changes without confirmation, and commit the output of the message command as is, without question, so also without a terminal. See the steps and the message command below.                                                  |
| `-n`, `--no-conventional`       | Accept commit messages that do not follow [Conventional Commits](#conventional-commits).                                                                                                                                                                                |

At least one `--repo` or `--folder` is required. Paths are resolved against the current directory, and a leading `~` is expanded to the home directory (PowerShell does not do it for native programs). The depth is split on the first colon only, so `2:C:\Users\me\Projets` is valid.

Discovery:

- A repository is a directory that contains a `.git` directory. Worktrees and submodules, whose `.git` is a file, are not detected.
- `--repo` paths are checked first, in order, then every `--folder`.
- The folder given to `--folder` is itself added when it is a repository, and its children are still explored.
- Among the children, entries are sorted case-insensitively. A repository found among them stops the descent; any other directory is explored while the depth allows it. `.git` directories are never explored. A missing or unreadable folder is skipped silently.
- A repository found several times (through `--repo` and `--folder`, overlapping folders, a symbolic link, another letter case on Windows) is processed once, at its first occurrence.

Classification:

| Category | Condition                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| skipped  | A `.nogitautomation` file exists at the root of the repository.                                                                                     |
| to push  | Uncommitted changes (or `git status` fails), no upstream branch (including a detached HEAD), or commits ahead of the upstream as of the last fetch. |
| to pull  | Everything else.                                                                                                                                    |

Each repository to push, in discovery order:

1. The reason (`has uncommitted changes.`, `has unpushed commits.` or `has no upstream branch.`) and the branch are printed, then `git status -sb` and `git diff --shortstat origin/<branch>`, and, for `has unpushed commits.`, the commits to push (`git log --oneline @{u}..HEAD`, without pager). These are informational: their failures do not stop the repository.
2. A detached HEAD is reported as a failure.
3. Without uncommitted changes, `Push <name>?` is asked, `no` by default. `no` prints `Skipping <name>.` and leaves the repository untouched, without reporting it as a failure. Without `--yes`, when stdin is not a terminal, `Cannot ask for a push confirmation in <name>: stdin is not a terminal.` is printed and the repository is reported as a failure. With `--yes`, the repository is pushed without question, also without a terminal.
4. With uncommitted changes, the commit message is asked, and it confirms the push: no other question follows. With `--message-command`, `Generating the commit message...` is printed and the command runs first. The question always shows a suggestion as its default answer: the output of the message command, or `--default-message` without message command or when it fails. Enter accepts it, Tab copies it into the input to edit it, typing replaces it. The answer is trimmed, then checked, and there is no implicit fallback: a blank answer (suggestion discarded with Backspace) shows `Commit message required.`, and an answer that does not follow [Conventional Commits](#conventional-commits) shows `Not a Conventional Commits message: <reason>`; in both cases the question stays open. `skip`, surrounding blanks ignored, leaves the repository untouched. Then `git add .` and `git commit -m <message>`. When stdin is not a terminal, the repository is reported as a failure instead, and the message command is not run, unless `--yes` and `--message-command` are both given. With both, no question is asked: the output of the message command is committed as is, also without a terminal, and a failure of the command fails the repository (see below). `--yes` without `--message-command` still asks the commit message.
5. `git push`, or `git push -u origin <branch>` when the branch has no upstream. A repository without an `origin` remote therefore fails on every run until it gets a `.nogitautomation` file.

Each repository to pull then runs `git pull`, unless it needed a push in the meantime.

Message command:

- The value is a command line, interpreted by the system shell (`cmd.exe` on Windows, `/bin/sh` elsewhere) in the directory of the repository, once per repository to commit, right before its question. It gets no input: its stdin is empty.
- A function defined in a shell profile is not visible to that shell: the command line has to start a shell that defines it, for instance `powershell -NoLogo -NonInteractive -Command <function>`, which loads the PowerShell profile, or, for a Bash function, `bash -c "$VAR"` with `VAR="$(declare -f <function>); <function>"` set by the caller: `export -f` does not work, because `/bin/sh` is dash on Debian and Ubuntu, which drops exported functions.
- Its stdout is the message: decoded as UTF-8, CRLF turned into LF, leading and trailing blanks removed. Inner lines are kept, so a subject and a body can be returned. Everything written to stdout counts, including the `Write-Host` output of a PowerShell child. Its stderr is shown as it is produced.
- An exit code other than 0, an output left empty once trimmed, or an output that does not follow [Conventional Commits](#conventional-commits), is a failure of the command. Without `--yes`, it prints `message command failed in <name>.` as a warning, and the question suggests `--default-message` instead (in `acp`, which has no default message, it is asked without suggestion). The repository is not reported as a failure.
- With `--yes`, the command is the only source of the message: its output is committed as is, without question, and `--default-message` and `skip` are not used. A failure of the command prints `message command failed in <name>.` as an error, nothing is committed, and the repository is reported as a failure; the next repositories are still processed. In `crawl`, `--yes` without `--message-command` is accepted: it only skips the push confirmation. In `acp`, it is a usage error.

A failing `git pull`, `git add`, `git commit` or `git push` prints `<step> failed in <name>.` and moves on to the next repository. The run ends with `All repos have been successfully synced.` and exit code 0, or with `<N> repo(s) failed : <names>` and exit code 1. Ctrl+C prints `Interrupted. Aborting sync.` and exits with 130.

### ignore

```sh
npx @lalba-anthony/git-companion ignore -p node_modules/ -p "*.log"
```

| Option                      | Effect                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-p`, `--pattern <pattern>` | Line to add to the `.gitignore`. Repeatable, at least one is required. An empty value or a value containing a line break is a usage error, and nothing is written. |

The file is the `.gitignore` at the root of the working tree that contains the current directory, as given by `git rev-parse --show-toplevel`: a linked worktree or a submodule uses its own root. Outside of a working tree, the `.gitignore` of the current directory is used.

1. A missing file is created first, and `Created <file>` is printed. When it cannot be created, `Failed to create <file> (<code>)` is printed, `<code>` being the system error code (`EACCES`...), and the function stops with exit code 1.
2. Each pattern, in command-line order, is compared with every line of the file: literally, as a whole line, carriage returns ignored so that a CRLF file matches too. A pattern found prints `'<pattern>' is already in <file>` and changes nothing. A pattern repeated on the command line is found on its second occurrence.
3. Otherwise the pattern is appended, followed by an LF, even in a CRLF file. An unterminated last line is terminated with an LF first. `Added '<pattern>' to <file>` is printed.
4. A pattern that cannot be read or written prints `Failed to write <file> (<code>)`, and the next patterns are still processed.

The function ends with exit code 0 when every pattern was added or already present, 1 otherwise. Patterns are written as given: leading and trailing spaces are kept and count in the comparison. Paths are printed in the native form of the platform.

### acp

```sh
npx @lalba-anthony/git-companion acp -m "feat: add the login page"
npx @lalba-anthony/git-companion acp -c "<command printing a commit message>"
npx @lalba-anthony/git-companion acp -c "<command printing a commit message>" -y
npx @lalba-anthony/git-companion acp
```

| Option                              | Effect                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-m`, `--message <message>`         | Commit message, used without question. Surrounding blanks are removed; a blank value, or a value that does not follow [Conventional Commits](#conventional-commits), is a usage error. |
| `-c`, `--message-command <command>` | Command line whose output is suggested as the commit message, with the same rules as for `crawl`.                                                                                      |
| `-y`, `--yes`                       | Commit the output of the message command as is, without question, so also without a terminal. Requires `--message-command`.                                                            |
| `-n`, `--no-conventional`           | Accept commit messages that do not follow [Conventional Commits](#conventional-commits).                                                                                               |

`--message` and `--message-command` cannot be used together: usage error. Without either, the message is asked. `--yes` without `--message-command` is a usage error.

Checks, in this order, before anything is changed:

1. Outside of a working tree: `Not a git repository.`, exit code 1.
2. The current directory must be the root of its working tree, as given by `git rev-parse --show-toplevel` (linked worktrees and submodules included), because `git add .` would only cover the current folder. Otherwise: `Not at repo root (<root>). Aborting.`, exit code 1. The paths are compared after resolving symbolic links and, on Windows, the letter case.
3. Nothing to commit (`git status --porcelain` prints nothing; a failing `git status` counts as changes): `Nothing to commit.`, exit code 0, without question and without running the message command. Local commits that are not pushed yet stay as they are.
4. Detached HEAD: `Detached HEAD. Aborting.`, exit code 1.

The message:

- With `--message`, no question is asked, so the function also runs without a terminal (scripts, pipelines).
- With `--message-command` and `--yes`, no question is asked either, and the function also runs without a terminal: `Generating the commit message...` is printed, the command runs at the root of the repository, and its output is committed as is. When the command exits with an error, prints nothing or prints a message that does not follow [Conventional Commits](#conventional-commits), `message command failed.` is printed as an error and the function stops with exit code 1, before anything is added.
- Otherwise the question `Commit message` is asked. When stdin is not a terminal, `Cannot ask for a commit message: stdin is not a terminal.` is printed instead, with exit code 1, and the message command is not run.
- With `--message-command`, `Generating the commit message...` is printed and the command runs at the root of the repository. Its output is shown as the default answer of the question: Enter accepts it, Tab copies it into the input to edit it, typing replaces it, Backspace discards it. When the command exits with an error, prints nothing or prints a message that does not follow [Conventional Commits](#conventional-commits), `message command failed.` is printed and the question is asked without suggestion. How the command line is run and how its output is read are described under [crawl](#crawl).
- The answer is trimmed, then checked: a blank answer shows `Commit message required.`, and an answer that does not follow Conventional Commits shows `Not a Conventional Commits message: <reason>`; in both cases the question stays open.
- With `--no-conventional`, any answer that is not blank is accepted, and a blank answer prints `Commit message required. Aborting.`, with exit code 1, and nothing is added.

Then `git add .`, `git commit -m <message>`, and `git push`, or `git push -u origin <branch>` when the branch has no upstream. The first failing step prints `git add failed.`, `git commit failed.` or `git push failed.` and stops with exit code 1; after a failed push, the commit stays in place. Success prints `Committed and pushed.` with exit code 0.

Every message goes to stdout; the output of git is shown as it is produced. Ctrl+C prints `Interrupted.` on stderr and exits with 130.

### stray

```sh
npx @lalba-anthony/git-companion stray -f 0:~/projects -f 2:~/Desktop/Projets
npx @lalba-anthony/git-companion stray -f 0:~/projects -b main -b trunk
```

| Option                        | Effect                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-r`, `--repo <path>`         | Repository to check. Repeatable. A path that is not a repository is ignored.                                                                                                           |
| `-f`, `--folder <depth:path>` | Folder searched for repositories. Repeatable. The depth prefix is required: `0` checks the direct children only, `N` goes `N` levels below.                                            |
| `-b`, `--branch <name>`       | Branch to watch. Repeatable. Replaces the default `main` and `master`: to keep `main`, repeat it (`-b main -b trunk`). Surrounding blanks are removed; a blank value is a usage error. |

At least one `--repo` or `--folder` is required. Repositories are discovered exactly as by [crawl](#crawl): same path resolution and `~` expansion, same discovery rules, same deduplication. A `.nogitautomation` file at the root of a repository opts it out of this function too.

A repository is stray when its current branch is a watched branch while at least one other branch exists. A detached HEAD is on no branch, so it is never watched. The function only reports: being stray is not a failure.

Each repository on a watched branch, in discovery order:

1. `Fetching <path>...`, then `git fetch --all --prune`: every remote is fetched, and the remote-tracking branches deleted on their remote are removed. The output of git is shown as it is produced, and git may ask for credentials. A failing fetch prints `git fetch failed in <name>.` as a warning, and the branches are checked as of the last fetch.
2. The other branches are the local branches and the remote-tracking branches of every remote, with the remote name removed (`origin/feature` and `upstream/feature` both count as `feature`; a remote name may contain a slash), symbolic refs such as `origin/HEAD` left out, deduplicated, without the current branch, and sorted case-insensitively. Merged branches count, and so do the other watched branches: a repository on `main` that also has a `master` branch is stray.
3. When there is at least one, `<name> is on <branch>, other branches : <list>` is printed as a warning.

The run prints `Crawling folders and scanning repos...`, then `<N> repo(s) skipped : <names>` and `<N> repo(s) on a watched branch : <names>`, the block of each repository on a watched branch, and ends with `<N> stray repo(s) : <names>`, or `No stray repo.`, and exit code 0.

A failing `git branch --show-current` (while scanning), `git remote` or `git for-each-ref` prints `git branch failed in <name>.`, `git remote failed in <name>.` or `git for-each-ref failed in <name>.` as an error, and the repository is not checked. The next repositories are still processed, and the run then ends with `<N> repo(s) failed : <names>` and exit code 1. Ctrl+C prints `Interrupted. Aborting check.` and exits with 130.

### unhooked

```sh
npx @lalba-anthony/git-companion unhooked -f 0:~/projects -f 2:~/Desktop/Projets
npx @lalba-anthony/git-companion unhooked -f 0:~/projects -p .githooks -p .hooks --fix
```

| Option                        | Effect                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-r`, `--repo <path>`         | Repository to check. Repeatable. A path that is not a repository is ignored.                                                                                                                                                                                                                                                            |
| `-f`, `--folder <depth:path>` | Folder searched for repositories. Repeatable. The depth prefix is required: `0` checks the direct children only, `N` goes `N` levels below.                                                                                                                                                                                             |
| `-p`, `--path <path>`         | Hooks folder expected in each repository, relative to its root. Repeatable. Replaces the default `.githooks`: to keep it, repeat it (`-p .githooks -p .husky`). Surrounding blanks are removed. A blank value, an absolute path, a path that starts with `~` and a path that leads out of the repository (`../hooks`) are usage errors. |
| `-x`, `--fix`                 | Enable the hooks of every unhooked repository with `git config --local core.hooksPath <path>`, `<path>` being the first `--path` present in the repository, written as given.                                                                                                                                                           |

At least one `--repo` or `--folder` is required. Repositories are discovered exactly as by [crawl](#crawl): same path resolution and `~` expansion, same discovery rules, same deduplication. A `.nogitautomation` file at the root of a repository opts it out of this function too.

A repository has hooks when at least one `--path` folder exists in it. An empty folder counts, a file does not, and the hooks themselves are not inspected: the executable bit that git requires outside of Windows is not checked. Values that lead to the same folder (`.githooks` and `./.githooks/`) count once.

Its hooks are enabled when the folder git runs them from is one of its `--path` folders or is inside one of them. That folder is the one printed by `git rev-parse --git-path hooks`: `core.hooksPath` read from the whole configuration (local, global and system), relative to the root of the repository when it is relative, else `.git/hooks`. Being inside counts because of tools such as husky, which keeps its hooks in `.husky` and points `core.hooksPath` to the generated `.husky/_`: `-p .husky` accepts it. Otherwise the repository is unhooked, which is not a failure, and `<name> has <folders> but git uses <folder>` is printed as a warning, with the folders present in `--path` order and the folder exactly as git prints it.

With `--fix`, each unhooked repository then gets `git config --local core.hooksPath <path>`, with the first `--path` folder present in it, written as given: a relative value keeps working when the repository moves. The local configuration takes precedence over a global `core.hooksPath`. Success prints `Enabled <path> in <name>.`; a failure prints `git config failed in <name>.` as an error, after the output of git. `--fix` writes the folder itself: for husky, which expects `.husky/_`, run its own install instead.

The run prints `Crawling folders and scanning repos...`, then `<N> repo(s) skipped : <names>` and `<N> repo(s) with hooks : <names>`, then, after a blank line, the lines of the unhooked repositories. It ends with one block: `<N> unhooked repo(s) : <names>`, or `No unhooked repo.`; with `--fix`, when a repository is unhooked, `<N> repo(s) fixed : <names>`; and `<N> repo(s) failed : <names>` when a repository failed. The exit code is 0 unless a repository failed.

A failing `git rev-parse --git-path hooks` prints `git rev-parse failed in <name>.` as an error, and the repository is not checked. It and a failing `git config` fail the repository: the next repositories are still processed, and the run ends with exit code 1. Ctrl+C prints `Interrupted. Aborting check.` and exits with 130.

### watch

```sh
npx @lalba-anthony/git-companion watch
npx @lalba-anthony/git-companion watch -i 2
```

| Option                       | Effect                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `-i`, `--interval <seconds>` | Seconds between two refreshes, default `5`. Surrounding blanks are removed; anything but a whole number of at least 1 is a usage error. |

Shows `git status -sb` of the current repository and refreshes it until Ctrl+C. The function never changes anything: it runs `git --no-optional-locks status -sb`, because a plain `git status` refreshes `.git/index` under `index.lock`, which can make a git command run at the same time in another terminal fail. It never fetches either, so the ahead and behind counts are those of the last fetch, pull or push.

Checks, in this order, after the option values:

1. stdout must be a terminal, since the screen is cleared on each round: otherwise `git-companion: cannot watch: stdout is not a terminal` on stderr, exit code 1.
2. Outside of a working tree: `Not a git repository.`, exit code 1.
3. The current directory must be the root of its working tree, compared as by [acp](#acp). Otherwise: `Not at repo root (<root>). Aborting.`, exit code 1.

Each round runs `git status -sb`, then clears the screen and draws a blank line, the header `Every <N>s: git status -sb    <HH:MM:SS>` (info style, local time of the refresh), a blank line and the output of git, its stderr included. The screen is cleared only once git is done, so it never stays blank while git starts. The next round starts `--interval` seconds after the end of the previous one, so rounds never overlap. An output taller than the window leaves a copy of itself in the scrollback on each round.

The colors of git are kept when the CLI uses colors (see [Environment variables](#environment-variables)) and the git configuration colors `git status` on a terminal (`color.status`, else `color.ui`), as read once at startup by `git config --get-colorbool color.status true`.

When `git status` fails (repository deleted or moved, corrupted `.git`, git missing from the PATH), the round is drawn as usual with the error of git, followed by `git status failed.` as an error, and the function stops with exit code 1. Ctrl+C leaves the last round on screen, prints a blank line and `Stopped watching.` as a warning, and exits with 130.

### harvest

```sh
npx @lalba-anthony/git-companion harvest --github github.com -r ~/projects
npx @lalba-anthony/git-companion harvest --github github.com --gitlab gitlab.com --gitlab git.example.com -r ~/projects --dry-run
npx @lalba-anthony/git-companion harvest --gitlab git.example.com -o acme -e "*-archive" -e "acme/legacy/*"
```

| Option                      | Effect                                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--github <host>`           | GitHub host: `github.com` or a GitHub Enterprise Server instance. Repeatable.                                                                                                                                                                  |
| `--gitlab <host>`           | GitLab host: `gitlab.com` or a private instance. Repeatable.                                                                                                                                                                                   |
| `-r`, `--root <path>`       | Folder that receives the clones, created when missing. Default: the current directory. A leading `~` is expanded.                                                                                                                              |
| `-o`, `--owner <name>`      | Account, organization or group to keep, instead of all. Repeatable, case ignored. A GitLab group includes its subgroups, and a subgroup is given by its full path (`acme/team`).                                                               |
| `-e`, `--exclude <pattern>` | Repository to leave out. Repeatable, case ignored. Compared with the name and with `<owner>/<name>`; `*` stands for any characters, slashes included. Replaces the default `.github`: to keep it, repeat it (`-e .github -e "acme/*"`). |
| `--archived`                | Include the archived repositories.                                                                                                                                                                                                             |
| `--forks`                   | Include the forks.                                                                                                                                                                                                                             |
| `--https`                   | Clone over HTTPS instead of SSH. Repositories already cloned keep their own remote URL.                                                                                                                                                        |
| `-d`, `--dry-run`           | Print what would be cloned and pulled, and change nothing. The hosts are still listed.                                                                                                                                                         |

At least one `--github` or `--gitlab` is required. A host is a bare host name with an optional port, without `https://`. The repositories are listed with the official CLI of each service, [`gh`](https://cli.github.com/) and [`glab`](https://docs.gitlab.com/cli/), which must be in the `PATH` and logged in to the host first: `gh auth login --hostname <host>`, `glab auth login --hostname <host>`. Listing the organizations requires the `read:org` scope on GitHub, which `gh auth login` requests by default.

The root must not be inside a Git working tree, since the clones would land in it: otherwise `cannot clone into <root>: it is inside the repository <path>` is printed on stderr, with exit code 1, before anything is listed.

Repositories listed on each host, the `--github` hosts first, then the `--gitlab` ones, each in command-line order:

- GitHub: the repositories owned by the logged-in account, then those of its organizations.
- GitLab: the personal projects of the logged-in account, then every project it is a member of, directly or through a group or subgroup. The personal projects of other users are left out.

They are then filtered. Each reason prints one line, `<N> repo(s) <reason> : <names>`: `excluded` (`--exclude`), `pending deletion` (GitLab, always left out), `archived`, `forked` and `empty` (no commit, always left out).

Every repository goes to `<root>/<name>`, without a folder for its owner. When several repositories have the same name, case ignored, the first one listed gets it, and the others print `<owner>/<name> ignored : name already taken by <owner>/<name>`. Then, for each repository:

| `<root>/<name>`                                                | Action                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Does not exist                                                 | `git clone`.                                                                   |
| Is a clone of this repository, over SSH or HTTPS               | `git pull --ff-only`, which fails when the local branch has diverged.          |
| Is a clone of this repository with a `.nogitautomation` file   | Left untouched, listed in `<N> repo(s) skipped : <names>`.                     |
| Is not a repository, has no `origin`, or has another `origin` | Left untouched, `<owner>/<name> ignored : <reason>` is printed as a warning. |

The origins are compared by host and path, whatever the protocol, the user and the port. An SSH host alias (`git@work:acme/api.git`) is therefore seen as another repository. The `.nogitautomation` file is read before the origin.

Clones and pulls run one after the other, with the output of git shown as it is produced, so git and ssh may ask for credentials. A failure prints `git clone failed in <owner>/<name>.` or `git pull failed in <owner>/<name>.`, and the run goes on. It ends with `<N> repo(s) cloned, <N> repo(s) pulled.`, or `Dry run: nothing was changed.`, then `<N> repo(s) failed : <names>` when there are any.

A host that cannot be listed (CLI missing, not logged in, network down) prints `Cannot list <host>: <reason>`, and the other hosts are still processed: a name it would have taken may then go to a repository of the next host. An organization that cannot be listed prints `Cannot list <organization> on <host>: <reason>` and the rest of the host is processed. The run then ends with `<N> host(s) not fully listed : <hosts>`. An `--owner` that matches no repository is reported as a warning.

The exit code is 1 when a repository failed or a host was not fully listed, 0 otherwise: ignored repositories are not failures. Ctrl+C prints `Interrupted. Aborting harvest.` and exits with 130. On Windows, an interrupted clone can leave an incomplete folder behind, whose next pull fails: delete it to clone again.

## Conventional Commits

`crawl` and `acp` only create commits whose message follows [Conventional Commits](https://www.conventionalcommits.org/), checked with the blocking rules of `@commitlint/config-conventional`, plus the blank line before the body that the specification requires. `-n`/`--no-conventional` turns the check off for the run. Commits created outside of the CLI, including the local commits that `crawl` pushes, are not checked.

| Message                                        | When it does not follow Conventional Commits                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--message` (acp), `--default-message` (crawl) | Usage error before anything runs: `option '--<name>' is not a Conventional Commits message: <reason>`, exit code 2.    |
| Output of the message command                  | Handled like a failure of the command: `message command failed.` (acp) or `message command failed in <name>.` (crawl). |
| Answer to the question                         | `Not a Conventional Commits message: <reason>` is shown under the question, which stays open.                          |

The message is split into lines on LF or CRLF, and the first line is the header. The rules are checked in this order, and only the first one that fails is reported:

| Rule                                                                                                                                                                                | Reason                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| The header is `<type>[(<scope>)][!]: <description>`, matched with the pattern of the commitlint parser, `^(\w*)(?:\((.*)\))?!?: (.*)$`: the scope may be empty or contain anything. | `header must be '<type>[(<scope>)][!]: <description>'` |
| The header does not end with whitespace.                                                                                                                                            | `header must not end with whitespace`                  |
| The type is not empty.                                                                                                                                                              | `type must not be empty`                               |
| The type is lowercase.                                                                                                                                                              | `type must be lowercase`                               |
| The type is one of `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`.                                                                    | `unknown type '<type>'`                                |
| The description does not start with an uppercase letter. A description that does not start with a letter is not checked: ``feat: `API` rework`` is accepted.                        | `description must not start with an uppercase letter`  |
| The description does not end with a full stop. An ellipsis (`...`) is accepted.                                                                                                     | `description must not end with '.'`                    |
| The header is at most 100 characters long (UTF-16 code units, as in commitlint).                                                                                                    | `header must not be longer than 100 characters`        |
| With more than one line, the second line is empty.                                                                                                                                  | `blank line required after the header`                 |
| Every other line is at most 100 characters long, unless it contains an `http://` or `https://` URL.                                                                                 | `body lines must not be longer than 100 characters`    |

The scope and the footers (`BREAKING CHANGE: ...`) are not checked. A header that starts with `BREAKING CHANGE:` fails the first rule.

## Argument rules

The function name must be the first argument. Everything after it belongs to that function.

Each function declares its own options. A function accepts only named options (`--name value`, `--name=value`, `-n value`, grouped boolean shorts such as `-qr value`); positional arguments, including `--`, are rejected. An option declared by another function is rejected like any unknown option: `unknown option '--x' for '<function>'`.

A string option needs a value. A value that starts with `-` must be passed inline (`--name=-x`), otherwise it is reported as missing. When an option is repeated, the last value wins, except for the options marked as repeatable in the help, which keep every value in order.

## Global flags

| Flag              | Effect                                  |
| ----------------- | --------------------------------------- |
| `-h`, `--help`    | Print the general usage block and exit. |
| `-v`, `--version` | Print the package version and exit.     |

Global flags are only accepted without a function: `git-companion -h crawl` is a usage error. When both are given, `--help` wins.

After a function, `-h` and `--help` print the usage block of that function. `-v` and `--version` are not valid after a function, and no function can declare `help`, `version`, `-h` or `-v`.

## Exit codes

| Code  | Meaning                                                                  |
| ----- | ------------------------------------------------------------------------ |
| `0`   | Success.                                                                 |
| `1`   | Failure: the function failed, or an unexpected error occurred.           |
| `2`   | Usage error: unknown function, unknown option, missing or invalid value. |
| `130` | Interrupted by the user (Ctrl+C), in every function.                     |

A usage error prints the message followed by the relevant usage block (the function's own block when the error concerns a function) on stderr. An interruption prints the function's own message, or `Interrupted.` on stderr.

## Environment variables

| Variable      | Effect                                                                           |
| ------------- | -------------------------------------------------------------------------------- |
| `DEBUG`       | Set to `1` to print the stack trace of a failure on stderr.                      |
| `NO_COLOR`    | Disables the colors. Colors are otherwise used only when stdout is a terminal.   |
| `FORCE_COLOR` | Enables the colors even when stdout is not a terminal (`0` or `false` disables). |
