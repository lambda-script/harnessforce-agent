---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

Add the `harnessforce-collector` plugin (`@harnessforce/claude-code-collector-plugin`): the Claude Code telemetry hooks alone, with no skills, commands or MCP server, installed in place of the `harnessforce` plugin with `claude plugin install harnessforce-collector@harnessforce-agent`. SessionStart now injects no session context when `session_context` is not chosen in `~/.harnessforce/config.json` or the file cannot be read, as the sending decision already sends nothing in that case; choose it with `harnessforce config set session-context minimal` or `full`. A machine from before the collection settings keeps `full`, also while only the plugin has updated. `harnessforce login` does not add the `harnessforce` plugin on a machine with the collector on, and `harnessforce logout` turns the collector off too.
