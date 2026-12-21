---
"@harnessforce/claude-code-plugin": patch
"@harnessforce/claude-code-mcp-plugin": patch
---

Claude Code cloud sessions are now recorded in the Harnessforce environment that `HARNESSFORCE_URL` in the cloud environment names, such as staging, instead of always in production. A registration that misses the time limit right after the VM starts no longer points at the network secret. When the hooks cannot send a cloud session, the one-line warning is now also in the session's context, because a cloud session does not show the session start's warning on screen. The `harnessforce-mcp` README says how to read another environment from a cloud session.
