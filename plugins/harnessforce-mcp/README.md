# harnessforce-mcp plugin for Claude Code

The `harnessforce-mcp` plugin gives Claude Code the Harnessforce MCP server `harnessforce`
(`${HARNESSFORCE_URL:-<connection URL>}/mcp`, HTTP). It is distributed through the `harnessforce-agent`
marketplace in this repository and as the npm package `@harnessforce/claude-code-mcp-plugin`, next to the
`harnessforce` plugin (`@harnessforce/claude-code-plugin`) that has the hooks and the skills.
To turn the MCP server on or off, use the one switch of the CLI, then log in again to apply it:

```sh
harnessforce config set mcp on
harnessforce login --mcp on
```

`harnessforce login --mcp on` alone does both in one step. The `--mcp on` is needed on the second line because
a plain `harnessforce login` keeps an `enabledPlugins` entry that is `false` (a plugin turned off in `/plugin`,
or left by an older CLI that logged in with `mcp` off). To turn it off, run `harnessforce config set mcp off` and
a plain `harnessforce login`. Login enables the plugin in `enabledPlugins` and installs it
when Claude Code does not have it. Only if that install fails, run
`claude plugin install harnessforce-mcp@harnessforce-agent` as a last resort.

The MCP server is a plugin of its own because Claude Code cannot load a plugin's `.mcp.json` on a condition:
a user can only turn off a whole plugin, or one MCP server per project. With the MCP server apart, the
`mcp` choice of the device (`harnessforce config set mcp on|off`) turns the plugin on or off in
`enabledPlugins` at the next `harnessforce login`, which installs it when it is on. A plugin you turned off in `/plugin` stays off at a plain `harnessforce login`, which keeps that `false`; `harnessforce login --mcp on` (or `--preset`) turns it on again. When `mcp` is off, login removes the entry instead of writing `false`. `harnessforce status` shows the `mcp` choice and says when the plugin is disabled in Claude Code.

Both plugins carry the same version as their npm packages, and a release tags the marketplace with the
version (`@harnessforce/claude-code-plugin@<version>`), so a device that pins the plugins pins both.

Codex reads `.codex-plugin/plugin.json`, which points at an empty MCP server file: Codex gets the MCP
server from `harnessforce login`, which writes `[mcp_servers.harnessforce]` to `config.toml`.
