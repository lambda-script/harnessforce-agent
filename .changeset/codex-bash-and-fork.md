---
"@harnessforce/cli": patch
---

`harnessforce login` now writes the Codex `PostToolUse` hook with `matcher = "^(apply_patch|Bash)$"` and replaces the `^apply_patch$` matcher an earlier login wrote (a matcher you changed is kept). `harnessforce hook post-tool-use` records the working tree of the absolute path a `Bash` command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start, whatever its exit code; not on Windows), so work done only through shell commands in a worktree links to its pull request. Only that path is read; the rest of the command is neither recorded nor sent. `harnessforce hook session-start` now registers a Codex session whose `source` is `fork`, since a forked session has a new session ID. Run `harnessforce login` again and trust the changed hook in `/hooks`; until you do, Codex runs neither `apply_patch` nor `Bash` through it.
