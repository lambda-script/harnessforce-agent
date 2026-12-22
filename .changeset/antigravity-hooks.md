---
"@harnessforce/claude-code-plugin": minor
---

Record Antigravity sessions: the plugin ships a native Antigravity `hooks.json` that registers each session as
`antigravity` under its `rootConversationId`, sends the work locations and commits and the counts of subagents and
MCP calls, and injects the session context. It never reads the last prompt.
