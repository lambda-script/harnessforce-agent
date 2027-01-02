# @harnessforce/claude-code-mcp-plugin

## 0.17.0

### Patch Changes

- 87264a2: Add a PNG listing icon at `.claude-plugin/icon.png` to the harnessforce and harnessforce-mcp plugins.

## 0.16.0

### Patch Changes

- 2465b60: Claude Code cloud sessions now appear in Harnessforce: at the end of each turn the hooks send the tokens and models of the conversation record, as `harnessforce import` does, so the session is listed with its cost. They are also recorded in the Harnessforce environment that `HARNESSFORCE_URL` in the cloud environment names, such as staging, instead of always in production. A registration that misses the time limit right after the VM starts no longer points at the network secret. When the hooks cannot send a cloud session, the one-line warning is now also in the session's context, because a cloud session does not show the session start's warning on screen. The `harnessforce-mcp` README says how to read another environment from a cloud session.

## 0.15.0

### Patch Changes

- f19e7f3: The `harnessforce-mcp` plugin can now be installed in claude.ai: its MCP server URL is `https://harnessforce.dev/mcp` with nothing to replace, instead of `${HARNESSFORCE_URL:-https://harnessforce.dev}/mcp`, which claude.ai showed as a placeholder in the custom connector.
  
  The plugin no longer follows `HARNESSFORCE_URL` in Claude Code. On a machine logged in to another environment with `harnessforce login --url`, `harnessforce login` and `harnessforce config set mcp on` keep Claude Code connected to that environment: they leave the plugin off and add the MCP server `harnessforce` for that environment to the user scope, and remove it when the machine comes back to the default endpoint or turns the MCP server off. `harnessforce status` shows that server. Codex is not affected.

## 0.14.0

No changes in this release.

## 0.13.1

No changes in this release.

## 0.13.0

### Patch Changes

- d1ce7df: Setup says how to log in to the Harnessforce MCP server in Claude Code and Codex, or how to turn it on when it is off. The `harnessforce-mcp` README says how to read another Project, and how to read several Projects in one session.

## 0.12.0

No changes in this release.

## 0.11.0

### Patch Changes

- 32dfbb0: Point every way to turn the MCP server on or off at `harnessforce config set mcp on|off` (and `harnessforce login --mcp`): the help, the READMEs and the message shown when the plugin cannot be installed, which names `claude plugin install` only as a last resort.
  
  `harnessforce status` now shows the `mcp` choice, and says when the harnessforce-mcp plugin was disabled in `/plugin` while `mcp` is on, or enabled while `mcp` is off and the next login would remove it (a plain `harnessforce login` no longer turns it back on, and removes the entry instead of writing `false` when `mcp` is off). `harnessforce login --mcp on` or `--preset` turns a disabled entry back on, which also repairs the `false` that `@harnessforce/cli` 0.10.0 and 0.11.0 wrote when `mcp` was off.

## 0.10.0

No changes in this release.
