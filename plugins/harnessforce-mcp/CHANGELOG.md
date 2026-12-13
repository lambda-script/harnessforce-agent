# @harnessforce/claude-code-mcp-plugin

## 0.12.0

No changes in this release.

## 0.11.0

### Patch Changes

- 32dfbb0: Point every way to turn the MCP server on or off at `harnessforce config set mcp on|off` (and `harnessforce login --mcp`): the help, the READMEs and the message shown when the plugin cannot be installed, which names `claude plugin install` only as a last resort.
  
  `harnessforce status` now shows the `mcp` choice, and says when the harnessforce-mcp plugin was disabled in `/plugin` while `mcp` is on, or enabled while `mcp` is off and the next login would remove it (a plain `harnessforce login` no longer turns it back on, and removes the entry instead of writing `false` when `mcp` is off). `harnessforce login --mcp on` or `--preset` turns a disabled entry back on, which also repairs the `false` that `@harnessforce/cli` 0.10.0 and 0.11.0 wrote when `mcp` was off.

## 0.10.0

No changes in this release.
