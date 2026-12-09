# harnessforce-mcp plugin for Claude Code

The `harnessforce-mcp` plugin gives Claude Code the Harnessforce MCP server `harnessforce`
(`${HARNESSFORCE_URL:-<connection URL>}/mcp`, HTTP). It is distributed through the `harnessforce-agent`
marketplace in this repository and as the npm package `@harnessforce/claude-code-mcp-plugin`, next to the
`harnessforce` plugin (`@harnessforce/claude-code-plugin`) that has the hooks and the skills.
`harnessforce login` installs it when the MCP server is on; to install it yourself, run:

```text
/plugin install harnessforce-mcp@harnessforce-agent
```

The MCP server is a plugin of its own because Claude Code cannot load a plugin's `.mcp.json` on a condition:
a user can only turn off a whole plugin, or one MCP server per project. With the MCP server apart, the
`mcp` choice of the device (`harnessforce config set mcp on|off`) turns the plugin on or off in
`enabledPlugins`, and `harnessforce login` installs it when it is on.

Both plugins carry the same version as their npm packages, and a release tags the marketplace with the
version (`@harnessforce/claude-code-plugin@<version>`), so a device that pins the plugins pins both.

Codex reads `.codex-plugin/plugin.json`, which points at an empty MCP server file: Codex gets the MCP
server from `harnessforce login`, which writes `[mcp_servers.harnessforce]` to `config.toml`.
