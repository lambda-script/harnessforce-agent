---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
"@harnessforce/semconv": minor
---

The Claude Code and Codex hooks now read the Git reflog of each working tree the session worked in, when they note it and at the end of every turn, and record the SHAs of the commits the session made there (commit, amend, cherry-pick, the end of a rebase). Commit messages and authors are never read. Working tree paths are kept only in the session's file on this machine.

At the end of a turn, the work locations and commits of each repository go to the Workspace that repository is decided for, with that Workspace's key. A Workspace other than the one the session is counted in first gets a registration of the session in that repository, and then only its work locations and commits: no cost, tokens, prompts, configuration or names of the other repositories. A session started outside a Git repository is registered in the first consented repository it works in, and that repository's Project becomes where it is counted. Work in a repository this machine cannot send yet is held for 7 days with the start, and sent once the repository can be sent.

The Claude Code plugin hands the session's file to the new `harnessforce allow --work-state` and needs CLI 0.12.0 or later. With a Workspace key from managed settings, the plugin still sends everything noted to that Workspace itself. `SessionWorkLocation` gains an optional `commits` list.
