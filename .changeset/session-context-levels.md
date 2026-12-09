---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

The record-session skill now links work to Issues with `harnessforce session start`, `candidates` and `complete`
instead of the Harnessforce MCP tools, so it works the same whether or not the MCP server is on. It uses the MCP
tools only on a machine that answers `organization_managed`. Add `harnessforce config get|set session-context
none|minimal|full`. `full` (the default, and what earlier versions did) adds the whole Harnessforce introduction at
session start, `minimal` adds the session ID, one line on whether the session is sent, and a short guide to linking
it to an Issue, and `none` adds nothing. `harnessforce status` shows the choice, and with `none` says that Sessions
are no longer linked to Issues automatically.
