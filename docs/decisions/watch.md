# watch decisions

Shows `git status -sb` of the current repository, refreshed until Ctrl+C. Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- It runs in a loop, so it must never run a command that modifies anything: `git --no-optional-locks status -sb` (a plain `git status` rewrites `.git/index` under `index.lock`), `git rev-parse --show-toplevel` and `git config --get-colorbool` only, and no fetch (ahead/behind are as of the last fetch).
- `-i/--interval <seconds>`, default `5`: trimmed, digits only, at least 1, else `option '--interval' expects a whole number of seconds of at least 1, got '<value>'` (usage error). The wait starts when the previous round ends: rounds never overlap.
- Checks, after the option values: stdout not a terminal is a `CommandError` (`cannot watch: stdout is not a terminal`, on stderr, exit 1); then acp's checks and texts, through `Cli` on stdout: `Not a git repository.` and `Not at repo root (<root>). Aborting.` (exit 1).
- Each round: git status is captured first, then `Cli.clear()` (which leaves a blank first line), the header `Every <N>s: git status -sb    <HH:MM:SS>` (info, local 24-hour time; it names `git status -sb`, not the real command line), a blank line, git's stdout, git's stderr on stderr. Output taller than the window piles up in the scrollback: accepted.
- git's colors: only when `context.colors` and `git config --get-colorbool color.status true` prints `true` (read once), passed as `-c color.status=always|never`.
- A failing `git status` draws the round as usual (header, git's error), then `git status failed.` (error) and exit 1: the watch stops, it does not retry.
- Ctrl+C prints a blank line and `Stopped watching.` (warning) below the last round, exit 130.
