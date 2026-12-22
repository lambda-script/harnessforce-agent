---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

The Claude Code and Codex hooks send when the agent starts and stops waiting for you (a permission prompt, or the end of a
turn) to `/v1/sessions/waits`, so Harnessforce can show which session is waiting. Only the agent, the session ID, the kind,
start or end, the time and, for a permission, the tool name are sent. With Codex, run `harnessforce login` again and trust
the new hooks in `/hooks`.
