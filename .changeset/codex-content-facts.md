---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
---

`harnessforce config set send-content off` no longer says that content is no longer sent from this machine. It now
says that Claude Code stops sending content, that Codex still sends tool arguments in full and tool output up to
2 KiB (Codex's default limit), and that Harnessforce does not store them. The introduction the hook adds to every session says
the same about Codex telemetry. `/harnessforce:setup` and `$harnessforce:setup` no longer hide errors that other
plugins' hooks show: setup still goes on, and tells the user that the error comes from another plugin's hook and
not from Harnessforce.
