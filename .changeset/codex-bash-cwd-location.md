---
"@harnessforce/cli": patch
---

`harnessforce hook post-tool-use` now also records the working tree of the directory a Codex `Bash` command ran in. Codex runs each command in its own working directory (the `workdir` argument), which does not appear in the command text and does not change the session's directory, so work done there, such as `git commit` in a worktree, now links to its pull request, as Claude Code's `CwdChanged` does. Only the repository and branch are sent, never the path.
