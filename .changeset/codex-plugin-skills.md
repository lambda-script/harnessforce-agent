---
"@harnessforce/claude-code-plugin": minor
"@harnessforce/cli": patch
---

Codex can now install the Harnessforce plugin for its skills, so a Codex agent records sessions on Issues with `record-session` as Claude Code does. Run `codex plugin marketplace add lambda-script/harnessforce-agent` and `codex plugin add harnessforce@harnessforce-agent`. The plugin's new `.codex-plugin/plugin.json` gives Codex `record-session`, `using-harnessforce` and `diagram` only: Codex no longer loads the Claude Code hooks, the MCP server whose URL it cannot expand, or the commands (Codex keeps its hooks and MCP server from `harnessforce login`). `harnessforce login` shows the two commands after writing the Codex configuration, and `record-session` tells a Codex user how to fix a hook that is not running.
