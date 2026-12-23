# Git Companion

[![npm](https://img.shields.io/npm/v/@lalba-anthony/git-companion.svg)](https://www.npmjs.com/package/@lalba-anthony/git-companion)

A companion tool for managing Git repositories efficiently.

## Usage

```sh
npx @lalba-anthony/git-companion <function> [options]
npx @lalba-anthony/git-companion <function> --help
```

Global flags, accepted only without a function: `-h, --help`, `-v, --version`.

| Function   | Purpose                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `crawl`    | Find Git repositories, commit and push the ones that need it, pull the others.       |
| `ignore`   | Add patterns to the `.gitignore` of the current repository.                          |
| `acp`      | Add, commit and push every change of the current repository.                         |
| `stray`    | Report the repositories on a watched branch while other branches exist.              |
| `unhooked` | Report the repositories that contain a hooks folder that git does not use.           |
| `watch`    | Show `git status -sb` of the current repository, refreshed until Ctrl+C, read-only.  |
| `harvest`  | Clone every repository of GitHub and GitLab accounts, pull the ones already cloned.  |

```sh
npx @lalba-anthony/git-companion crawl -r ~/.claude -f 0:~/projects -f 2:~/Desktop/Projets
npx @lalba-anthony/git-companion ignore -p node_modules/ -p "*.log"
npx @lalba-anthony/git-companion acp -m "feat: add the login page"
npx @lalba-anthony/git-companion stray -f 0:~/projects
npx @lalba-anthony/git-companion unhooked -f 0:~/projects --fix
npx @lalba-anthony/git-companion watch -i 2
npx @lalba-anthony/git-companion harvest --github github.com --gitlab gitlab.com -r ~/projects
```

`crawl` and `acp` only commit messages that follow [Conventional Commits](https://www.conventionalcommits.org/); `-n`/`--no-conventional` turns the check off.

Requires Node.js 24 or later and `git` in the `PATH`. `harvest` also needs `gh` for GitHub and `glab` for GitLab, logged in to each host.

## Documentation

- [Usage](docs/usage.md) -- running from a clone, functions, argument rules, flags, exit codes, environment variables
- [Architecture](docs/architecture.md) -- module graph, adding a function, design decisions
- [Git](docs/git.md) -- how to use Git with this project
- [Release](docs/release.md) -- how publication is automated

## License

MIT
