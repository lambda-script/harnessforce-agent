# Building the local marketplace

The marketplace in this repository installs the plugins built against the production connection URL:
Claude Code from the folders `distribution/harnessforce` and `distribution/harnessforce-mcp`, Codex from npm. Internal testers and developers who need a staging or local `apps/web` build the plugin
and the CLI from this repository and install the build output instead. Staging builds are never
published to npm or committed to the marketplace in this repository.

## Build

```sh
pnpm install
HARNESSFORCE_BUILD_URL=<apps/web base URL> pnpm build
```

`HARNESSFORCE_BUILD_URL` must be `https:`, or `http:` for `localhost`, `127.0.0.1` and `[::1]`. Without
it the build uses the production default `https://harnessforce.dev`; a value that is not allowed fails the
build instead of falling back. The same value becomes the default connection
of `harnessforce` and the plugin's MCP server URL, so the two never disagree; the plugin build fails if
`packages/cli` was built with a different value.

Give the exact origin `apps/web` serves, not merely an equivalent one: `http://127.0.0.1:3000` and
`http://localhost:3000` are different origins. `apps/web` derives the protected resource metadata of
`/mcp` from its own host, and Claude Code refuses to log in to an MCP server whose advertised resource
does not match the URL in `.mcp.json` (`Failed to connect — Protected resource … does not match
expected …`). Read the host from the running `apps/web` instead of assuming it.

The build writes three outputs: `plugins/harnessforce/dist/npm`, the package published to npm as
`@harnessforce/claude-code-plugin` (no CLI tarballs), the marketplace directory
`plugins/harnessforce/dist/marketplace` described below, and `plugins/harnessforce/dist/distribution` (and
`plugins/harnessforce-mcp/dist/distribution`), the plugin built for the production connection URL whatever
`HARNESSFORCE_BUILD_URL` says. After changing a plugin, run `node scripts/write-distribution.mjs` to copy
the last one into `distribution/` and commit the result; the plugin tests fail while they differ. It also copies `plugins/harnessforce-mcp/dist/npm`, the
`harnessforce-mcp` plugin published as `@harnessforce/claude-code-mcp-plugin`, into the marketplace. The
plugins in it contain:

- `hooks/hooks.json` and `scripts/`: the session registration hooks (see the
  [plugin README](../../plugins/harnessforce/README.md)).
- `plugins/harnessforce-mcp/.mcp.json` (the `harnessforce-mcp` plugin): the Harnessforce MCP server `harnessforce` at `<HARNESSFORCE_BUILD_URL>/mcp`
  over HTTP. The URL has no variable: claude.ai copies it into a custom connector as it is and does not
  expand `${...}`, so `HARNESSFORCE_URL` and `harnessforce login --url` do not move it. To use another
  environment, build for it, or see
  [Pointing `harnessforce` at another environment](../development.md#pointing-harnessforce-at-another-environment).
  Claude Code asks you to log in with the browser and pick a Workspace the first time a tool is used.
- `skills/record-session/SKILL.md`: the skill that records a session through the MCP tools.
- `skills/propose-improvements/`: the skill and script that `/harnessforce:insights` uses to judge and
  write proposals.
- `commands/`: `/harnessforce:setup`, `/harnessforce:insights`, `/harnessforce:status`, `/harnessforce:import`
  and `/harnessforce:help`.
- `codex/skills/`: `$harnessforce:setup`, `$harnessforce:status`, `$harnessforce:import` and
  `$harnessforce:help`, the skills only Codex reads (`.codex-plugin/plugin.json`).
- `cli/`: the `@harnessforce/cli` and `@harnessforce/semconv` tarballs from the same build.
  `/harnessforce:setup` and `$harnessforce:setup` in the build output install these
  (`npm install -g <semconv tarball> <cli tarball>`) instead of the CLI on npm, and the build output's setup,
  `$harnessforce:status` and `$harnessforce:import` do not check the CLI version.

The copy of the plugin in this repository has no hooks and no MCP server, and its
`/harnessforce:setup` installs `@harnessforce/cli` from npm.

## Install on your machine

In Claude Code:

```text
/plugin marketplace add <absolute path to plugins/harnessforce/dist/marketplace>
/plugin install harnessforce@harnessforce-agent
/harnessforce:setup
```

`/harnessforce:setup` checks for Node.js 18 or later, installs the CLI from the build output, runs
`harnessforce login` and `harnessforce import`, shows the remaining workspace steps from `harnessforce status`,
and asks you to restart Claude Code. Run it again after the restart to
confirm that the first event arrived. When the chosen preset turns the MCP server on, `harnessforce login`
enables and installs `harnessforce-mcp@harnessforce-agent` from the same marketplace. With the metadata preset,
`harnessforce config set mcp on` does the same without logging in again.

In Codex:

```sh
codex plugin marketplace add <absolute path to plugins/harnessforce/dist/marketplace>
codex plugin add harnessforce@harnessforce-agent
```

Then type `$harnessforce:setup` in a Codex session. It runs the same steps, asking you to approve each CLI
command it runs outside Codex's sandbox, asks you to run `codex mcp login harnessforce` when the MCP server
is on, and after the restart asks you to trust the hooks.

If the environment already registers a `harnessforce-agent` marketplace from another source (for example the
npm-backed one in the README), `/plugin marketplace add` fails with `its source doesn't match its
extraKnownMarketplaces entry`. Delete the existing marketplace in `/plugin` first, or point the `source` of the
`extraKnownMarketplaces` entry at the build output. The same applies in reverse when you return to the
README's marketplace.

Claude Code reads a directory marketplace in place: the installed plugin keeps pointing at the build
output instead of being copied into the plugin cache, and the bundled CLI tarballs are installed from
that same directory. Keep the output at the registered path while the plugin stays installed. Removing
it, or building inside a worktree and then deleting that worktree, leaves the plugin failing to load
(`failed to load`, `cache-miss`) until the output is back at the same path.

## Distribute to an organization

In the managed settings, set the marketplace source to
`{"source": "directory", "path": "<absolute path to the build output>"}` under
`extraKnownMarketplaces["harnessforce-agent"]` and enable `harnessforce@harnessforce-agent` in
`enabledPlugins`. Every machine must have the build output at the same absolute path.
