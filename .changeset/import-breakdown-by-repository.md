---
"@harnessforce/cli": minor
---

`harnessforce import` now lists each repository it read, with the Workspace and project its sessions were sent to and how many sessions were imported, already sent, rejected for an invalid format, unreadable (Codex model or token count) or not assigned to a project. `--json` prints the same breakdown, with the totals by reason, as one JSON object. A repository this machine does not send shows `not sent`. Sessions that were dropped before their repository was known (outside the import window, outside a git repository) stay in the totals only.

`--claude-config-dir <dir>` and `--codex-home <dir>` read the records of Claude Code and Codex from an absolute path you give on the command line, for machines that keep them away from `~/.claude` and `~/.codex`. The `CODEX_HOME` and `CLAUDE_CONFIG_DIR` of the process environment are still not read, because a repository's settings can change them.
