# Git hooks

`core.hooksPath` is set to this directory (repo-local config).

- `commit-msg`: conventional-commit subject gate — `<type>(<scope>): <subject>`.
  Bare-topic prefixes are the recurring incident class this gate exists to stop.

After a fresh clone, run once: `git config core.hooksPath .githooks`
