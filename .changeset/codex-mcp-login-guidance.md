---
"@harnessforce/claude-code-plugin": patch
---

The `record-session` skill now tells the user how to log in when the Harnessforce MCP tools are missing, instead of failing silently. Codex shows none of a server's tools until `codex mcp login harnessforce`, so the skill says once: "The Harnessforce MCP server is not connected, so the Issue cannot be read and the Session cannot be recorded. In Claude Code, run `/mcp` and sign in to harnessforce. In Codex, run `codex mcp login harnessforce`, then start a new session. If Codex has no MCP server named harnessforce, add it first as the Harnessforce docs for Codex describe", and continues the work.

`/harnessforce:setup` now also tells Codex users the two commands that install the Harnessforce plugin for Codex and `codex mcp login harnessforce`, before they restart.
