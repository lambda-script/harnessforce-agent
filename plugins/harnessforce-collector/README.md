# harnessforce-collector plugin for Claude Code

The `harnessforce-collector` plugin has only the Harnessforce telemetry hooks for Claude Code: the same hooks
as the `harnessforce` plugin (`@harnessforce/claude-code-plugin`), with no skills, no commands and no MCP
server. Its hooks send only to the Harnessforce ingest endpoint that `harnessforce login` saved; the
`harnessforce` CLI they start to decide whether a session is sent reads the list of assigned repositories
from Harnessforce, as it does in every configuration. It is
distributed through the `harnessforce-agent` marketplace in this repository and as the npm package
`@harnessforce/claude-code-collector-plugin`.

Use it in place of the `harnessforce` plugin, not next to it: with both on, every hook runs twice. After
`harnessforce login`, install it and turn the `harnessforce` plugin off:

```sh
claude plugin install harnessforce-collector@harnessforce-agent
claude plugin disable harnessforce@harnessforce-agent
```

`harnessforce login` keeps an `enabledPlugins` entry that is `false`, and on a machine with the collector on
it does not add the `harnessforce` plugin, so it does not turn the `harnessforce` plugin on again.
`harnessforce logout` turns both plugins off.

What else runs is each chosen on its own, as with the `harnessforce` plugin:

- Session context: SessionStart injects nothing unless `session_context` in `~/.harnessforce/config.json` is
  `minimal` or `full` (`harnessforce config set session-context minimal`). A missing or unreadable setting
  injects nothing. Without the `record-session` skill, an agent that is given the session context runs the
  `harnessforce session` commands it names.
- The MCP server: the `harnessforce-mcp` plugin, turned on with `harnessforce config set mcp on`.
- Importing past sessions: `harnessforce import`, run by hand.

The plugin carries the same version as the `harnessforce` plugin, and a release tags the marketplace with the
version (`@harnessforce/claude-code-plugin@<version>`), so a device that pins the plugins pins it too. It is a
Claude Code plugin only: Codex gets its hooks from `harnessforce login`, which writes them to `config.toml`.
