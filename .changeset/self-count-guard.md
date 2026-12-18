---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

A `PreToolUse` hook for `Bash` in the Claude Code plugin and in Codex (`harnessforce hook pre-tool-use`, written to `config.toml` by `harnessforce login`) now blocks a command that counts past work itself, and names the Harnessforce MCP tools to use instead (`aggregate_sessions`, `list_sessions`, `search_logs`, `list_evaluations`), how to connect the MCP server, and that a value Harnessforce does not have is reported, not counted. It blocks `gh pr list` and `gh search prs` that take 100 or more pull requests including merged ones with `mergedAt`, `createdAt` or `closedAt`, and a bulk read of `~/.claude/projects` or `~/.codex/sessions` that counts the records. It does not read inside scripts or `bash -c`, `gh api`, or the same data taken in several smaller calls. The hook sends nothing. Set `HARNESSFORCE_SELF_COUNT_GUARD=off` in the environment of the agent to turn it off.

The `SessionStart` context now says in one line, when the Harnessforce MCP server is set up but cannot be used, that the agent should ask the user to connect it in its first reply (`/mcp` in Claude Code, `codex mcp login harnessforce` in Codex) and not count past work itself in the meantime. Claude Code reads the state with `claude mcp get`, Codex with `codex mcp list --json`; when the state cannot be read, nothing is added.
