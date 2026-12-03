# ignore decisions

Every point below was decided by the user. Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Options: `-p/--pattern <pattern>` is repeatable and at least one is required. An empty value or a value containing CR or LF is a usage error, checked before anything is written. Patterns are not trimmed.
- Target: the `.gitignore` at `git rev-parse --show-toplevel` (linked worktrees and submodules included, unlike crawl's discovery), or in the current directory outside of a working tree. git missing from the PATH is an error (exit 1), not a fallback to the current directory.
- A missing file is created first (`Created <file>`). A creation failure prints `Failed to create <file> (<code>)` and stops with exit 1.
- A pattern is compared literally with whole lines, CRs ignored. When present: `'<pattern>' is already in <file>`, nothing written, exit 0.
- Appending always uses LF, even in a CRLF file; an unterminated last line gets an LF first.
- A read or write failure prints `Failed to write <file> (<code>)` and the next patterns are still processed; the run then ends with exit 1. An error without a system code surfaces as `unexpected error`.
- Output: every message goes to stdout through `Cli`, styled by outcome: `Created` info, `Added` success, already present warning, failures error. No `onInterrupt`: Ctrl+C prints the generic `Interrupted.`.
