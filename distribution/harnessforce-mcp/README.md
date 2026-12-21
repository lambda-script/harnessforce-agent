# harnessforce-mcp plugin for Claude Code

The `harnessforce-mcp` plugin (shown as "Harnessforce") gives Claude Code the Harnessforce MCP server
`harnessforce` (`https://harnessforce.dev/mcp`, HTTP). It is distributed through the
`harnessforce-agent` marketplace in this repository, next to the `harnessforce` plugin that has the hooks and
the skills. Claude Code installs it from the folder [`distribution/harnessforce-mcp`](../../distribution/harnessforce-mcp);
Codex reads the npm package `@harnessforce/claude-code-mcp-plugin`.

```text
/plugin marketplace add lambda-script/harnessforce-agent
/plugin install harnessforce-mcp@harnessforce-agent
```

## What it sends

The plugin has no hooks and no scripts. It only declares the MCP server. Claude Code connects to
`https://harnessforce.dev/mcp` when a session starts, logs in with your browser (OAuth) the first time, and sends the
input of each tool the agent calls. The tools read and change the Issues, Sessions and other data of the
Workspace and the Project you chose at login; what each one returns is subject to your role. Harnessforce keeps
the data as described in the [privacy policy](https://harnessforce.dev/en/legal/privacy).

## Turn it on

On a machine that is logged in to Harnessforce:

```sh
harnessforce config set mcp on
```

The command sets up Claude Code and Codex at once. It does not log in again, and the ingest key of the machine
does not change. It installs this plugin in Claude Code, writes `[mcp_servers.harnessforce]` to Codex's
`config.toml`, and prints the steps that remain:

1. Claude Code: run `/reload-plugins` in an open session, or restart Claude Code. Then run `/mcp` and choose
   harnessforce, or run `claude mcp login plugin:harnessforce-mcp:harnessforce` in a terminal.
2. Codex: run `codex mcp login harnessforce` in a terminal, then restart Codex.
3. In the browser, choose the Workspace and the one Project the tools read. Each agent has its own login.

`harnessforce config set mcp off` turns it off in both agents. On a machine that is not logged in, run
`harnessforce login --mcp on`.

If the plugin cannot be installed, the command changes nothing and says so: Claude Code downloads the plugin
from GitHub and npm, so check the network and proxy, then run the command again. `harnessforce status` shows
the `mcp` choice, the server each agent uses, and the command that fixes a difference between the two (for
example, after you turned the plugin off in `/plugin`).

A CLI that only saves the choice prints `harnessforce login --mcp on` as the next step. Run that, or update the
CLI with `npm install -g @harnessforce/cli@latest`.

## Choose the Project

A login reads one Project. To see which one, ask the agent to call the `list_projects` tool of harnessforce.
The CLI cannot see the login or the Project.

To read another Project, log in again and choose it in the browser. You do not need to log out first. Then
restart the agent:

```sh
claude mcp login plugin:harnessforce-mcp:harnessforce
codex mcp login harnessforce
```

The login you replace is not revoked. You can revoke it on your Account page in Harnessforce.

To read several Projects in one session, add the server once for each Project, under its own name, and choose a
different Project at each login. `<connection URL>` is the URL `harnessforce status` shows before `/mcp`.

In Codex, add one server for each further Project. `codex mcp add` starts the login itself:

```sh
codex mcp add harnessforce-ops --url <connection URL>/mcp
```

In Claude Code, add one server for **every** Project, including the first. A server you add with the same URL
takes the place of the one from this plugin, which then disappears from `/mcp`:

```sh
claude mcp add --scope user --transport http harnessforce-web <connection URL>/mcp
claude mcp login harnessforce-web
claude mcp add --scope user --transport http harnessforce-ops <connection URL>/mcp
claude mcp login harnessforce-ops
```

`harnessforce config set mcp off` does not remove servers you added yourself. Remove them with
`claude mcp remove --scope user <name>` and `codex mcp remove <name>`.

## Use it in claude.ai

When you install the plugin in claude.ai, the custom connector it adds has the server URL
`https://harnessforce.dev/mcp`. Keep the URL as it is and add the connector.

To use another Harnessforce environment, such as staging, change the server URL of the connector to that
environment's URL followed by `/mcp` (for example `https://stg.harnessforce.dev/mcp`), or add a custom
connector with that URL yourself.

The plugin itself always connects to `https://harnessforce.dev/mcp`. On a machine logged in to another
environment (`harnessforce login --url https://stg.harnessforce.dev`), `harnessforce login` and
`harnessforce config set mcp on` do not turn the plugin on in Claude Code. They add the MCP server
`harnessforce` for that environment to the user scope instead
(`claude mcp add --scope user --transport http harnessforce https://stg.harnessforce.dev/mcp`), and remove it
again when the machine logs in to `https://harnessforce.dev` or turns the MCP server off. Codex uses the
environment that `harnessforce login` wrote to `config.toml`.

### Cloud sessions

The plugin does not follow `HARNESSFORCE_URL`, in cloud sessions either: claude.ai copies the URL of the
plugin's `.mcp.json` into the connector as it is and does not expand variables, so the URL has none. A cloud
session (`claude --cloud`, claude.ai/code, routines) uses the connectors of your claude.ai account, and
`HARNESSFORCE_URL` in the cloud environment moves only where the `harnessforce` plugin's hooks send the
session (see the `harnessforce` plugin's README), not this server. To read staging from a cloud session,
change the server URL of the connector to `https://stg.harnessforce.dev/mcp`, or add a custom connector with
that URL, as above. The cloud environment's network settings must allow the host of the URL you choose; the
agent proxy refuses the others with 403, and the server then shows as not connected.

## Why it is a plugin of its own

Claude Code cannot load a plugin's `.mcp.json` on a condition: a user can only turn off a whole plugin, or one
MCP server per project. With the MCP server apart, the `mcp` choice of the machine turns the plugin on or off in
`enabledPlugins`. A plugin you turned off in `/plugin` stays off at a plain `harnessforce login`, which keeps
that `false`; `harnessforce config set mcp on` and `harnessforce login --mcp on` (or `--preset`) turn it on
again. When `mcp` is off, the entry is removed instead of written as `false`.

Both plugins carry the same version as their npm packages, and a release tags the marketplace with the
version (`@harnessforce/claude-code-plugin@<version>`), so a device that pins the plugins pins both.

Codex reads `.codex-plugin/plugin.json`, which points at an empty MCP server file: Codex gets the MCP
server from the CLI, which writes `[mcp_servers.harnessforce]` to `config.toml`.
