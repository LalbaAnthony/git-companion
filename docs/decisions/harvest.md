# harvest decisions

Derived from a proof of concept of the user (a PowerShell script), whose behavior was not kept as is. It clones every repository of GitHub and GitLab accounts and pulls the ones already cloned. Every point below was decided by the user, except those listed under [Implementation choices](#implementation-choices). Do not change any of them without asking. `docs/usage.md` describes the resulting behavior in full.

- Services: GitHub and GitLab, private instances included, listed through the official CLIs (`gh`, `glab`), which hold the authentication. Direct HTTP calls with a token were rejected. Gitea, Forgejo and Bitbucket are out of scope.
- `--github <host>` and `--gitlab <host>`, repeatable, at least one required, because the type of a private instance cannot be deduced from its name. All the GitHub hosts come before the GitLab ones, each in command-line order.
- Scope: the account, then its organizations (GitHub) or every project it is a member of, directly or through a group (GitLab). The personal repositories of other users are left out.
- `-o/--owner <name>`, repeatable, only filters that scope: it never reaches an owner the user does not belong to. A GitLab group covers its subgroups. A value without any match is a warning.
- `-e/--exclude <pattern>`, repeatable, `*` wildcard, case ignored, compared with the name and `<owner>/<name>`. Given values replace the default `.github`.
- Left out by default: archived (`--archived` includes them) and forks (`--forks` includes them). Always left out: empty repositories and GitLab projects pending deletion.
- `-r/--root <path>` defaults to the current folder. A root inside a Git working tree is refused, explicit or not, before any listing.
- Flat layout, `<root>/<name>`. On a name collision, case ignored, the first one listed wins and the other is a warning, not a failure.
- SSH by default, `--https` for HTTPS.
- An existing clone gets `git pull --ff-only`, only when its `origin` is the expected repository (SSH and HTTPS are equivalent); otherwise a warning, and nothing is touched. An SSH host alias counts as another repository: accepted. A `.nogitautomation` file opts the clone out, as in crawl.
- `-d/--dry-run` prints the plan without writing. There is no confirmation question.
- Clones and pulls are sequential, with the output of git visible, so that credentials can be asked.
- A host that cannot be listed does not stop the others; the exit code is then 1.
- Shorts: `-r`, `-o`, `-e` and `-d` only.
- Output in the style of crawl: one line per reason for the repositories left out, then a block per clone or pull, then the summary.

## Implementation choices

Not submitted to the user one by one: the exact wording of the messages; an organization that cannot be listed is handled like a host (error, the rest goes on, exit code 1); an existing folder without `origin` is a warning.
