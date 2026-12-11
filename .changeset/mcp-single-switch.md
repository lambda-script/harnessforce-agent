---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
"@harnessforce/claude-code-mcp-plugin": patch
---

Point every way to turn the MCP server on or off at `harnessforce config set mcp on|off` (and `harnessforce login --mcp`): the help, the READMEs and the message shown when the plugin cannot be installed, which names `claude plugin install` only as a last resort.

`harnessforce status` now shows the `mcp` choice, and says when the harnessforce-mcp plugin was disabled in `/plugin` while `mcp` is on (`harnessforce login` no longer turns it back on, and removes the entry instead of writing `false` when `mcp` is off).
