---
"@harnessforce/claude-code-plugin": minor
"@harnessforce/cli": patch
---

The Claude Code plugin counts the turns that ended on a rate limit and sends the number with the session usage
summary (`limit_hits`). Only the count is sent, never the error text. Sessions without a screen (`claude -p`, the Agent SDK) send no number. When the server does not accept the count yet, the rest of the summary is still sent.
