---
"@harnessforce/claude-code-plugin": minor
---

Claude Code cloud sessions now send what the configuration of their key allows. With a `team` configuration the
hooks send the config snapshot, including the plugins the session takes from your claude.ai account, and the
usage summary of skills, subagents and MCP servers at the end of each turn. When the CLI is missing, the session
start installs `@harnessforce/cli` in the background without waiting for it, and says in one line if it could not.
