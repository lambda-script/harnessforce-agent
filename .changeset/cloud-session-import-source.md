---
"@harnessforce/claude-code-plugin": patch
---

A Claude Code cloud session whose environment holds a Workspace key now sends its model, tokens and tool calls at
the end of each turn. Before, the ingest refused them with HTTP 403, so the session was missing from Harnessforce.
