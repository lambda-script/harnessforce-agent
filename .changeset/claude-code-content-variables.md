---
"@harnessforce/cli": patch
---

Keep Claude Code content on the machine after `send-content off` even when a repository's `.claude/settings.json` or the shell turns an `OTEL_LOG_*` content variable on: `harnessforce otel-headers` then gives Claude Code no key, so the session sends no telemetry.
