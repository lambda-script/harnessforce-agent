---
"@harnessforce/claude-code-plugin": minor
"@harnessforce/cli": minor
---

Move the MCP server into its own plugin, `harnessforce-mcp` (`@harnessforce/claude-code-mcp-plugin`), so that it can be turned off without the hooks and skills. `harnessforce login` enables and installs it when the MCP server is on, and the first run of the new CLI and the plugin's `SessionStart` hook enable it on a machine that had the `harnessforce` plugin on before. The marketplace now installs both plugins at the version of the release, and the release tags that marketplace.
