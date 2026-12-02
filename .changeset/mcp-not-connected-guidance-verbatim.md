---
"@harnessforce/claude-code-plugin": patch
---

When the Harnessforce MCP server is not connected, the `record-session` skill now has the agent relay the login message word for word in its final reply, with both the Claude Code (`/mcp`) and the Codex (`codex mcp login harnessforce`) commands. With Codex 0.172.0, the agent had reworded the message and dropped the command, or said it only in a progress update and left it out of the final reply.
