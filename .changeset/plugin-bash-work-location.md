---
"@harnessforce/claude-code-plugin": patch
"@harnessforce/cli": patch
---

The Claude Code plugin's work location hook now also runs on `PostToolUse` of `Bash` (`matcher` `^(Write|Edit|Bash)$`) and records the working tree of the absolute path a command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start; not on Windows), so work a session or its subagents do only through shell commands in a worktree links to its pull request. Only commands that succeeded are observed, since a failed one runs `PostToolUseFailure`. Only that path is read; the rest of the command is neither recorded nor sent. The `using-harnessforce` text that both the plugin and `harnessforce` add to the context now lists `Bash` among the tools after which the working tree is noted.
