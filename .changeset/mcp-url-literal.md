---
"@harnessforce/claude-code-mcp-plugin": patch
"@harnessforce/cli": patch
---

The `harnessforce-mcp` plugin can now be installed in claude.ai: its MCP server URL is `https://harnessforce.dev/mcp` with nothing to replace, instead of `${HARNESSFORCE_URL:-https://harnessforce.dev}/mcp`, which claude.ai showed as a placeholder in the custom connector.

The plugin no longer follows `HARNESSFORCE_URL` in Claude Code. On a machine logged in to another environment with `harnessforce login --url`, `harnessforce login` and `harnessforce config set mcp on` keep Claude Code connected to that environment: they leave the plugin off and add the MCP server `harnessforce` for that environment to the user scope, and remove it when the machine comes back to the default endpoint or turns the MCP server off. `harnessforce status` shows that server. Codex is not affected.
