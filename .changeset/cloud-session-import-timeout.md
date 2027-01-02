---
"@harnessforce/claude-code-plugin": patch
---

In a Claude Code cloud session, the end of a turn now waits up to 5 seconds, not 2, to send the session's tokens and model, so a slow answer no longer drops them.
