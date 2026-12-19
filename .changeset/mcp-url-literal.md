---
"@harnessforce/claude-code-mcp-plugin": patch
"@harnessforce/cli": patch
---

The `harnessforce-mcp` plugin can now be installed in claude.ai: its MCP server URL is `https://harnessforce.dev/mcp` with nothing to replace, instead of `${HARNESSFORCE_URL:-https://harnessforce.dev}/mcp`, which claude.ai showed as a placeholder in the custom connector.

The plugin no longer follows `HARNESSFORCE_URL` in Claude Code. On a machine logged in to another environment with `harnessforce login --url`, `harnessforce config set mcp on` prints the two commands that turn the plugin off and add that environment's MCP server, and `harnessforce status` shows the server the plugin really uses. Codex is not affected.
