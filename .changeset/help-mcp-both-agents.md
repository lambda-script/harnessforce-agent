---
"@harnessforce/cli": patch
---

`harnessforce login --help` and `harnessforce config --help` now say that `mcp` turns the Harnessforce MCP server on
and off for Claude Code as well as Codex. Since the MCP server became the `harnessforce-mcp` plugin, `mcp` also
switches that plugin in Claude Code's `enabledPlugins`.
