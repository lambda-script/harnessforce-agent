---
"@harnessforce/cli": patch
---

`harnessforce run --issue <id> -- codex` now starts Codex with `--no-daemon`, so the Codex `SessionStart` hook receives `HARNESSFORCE_ISSUE` even when Codex's shared background server is already running, and it no longer sets `OTEL_BLRP_SCHEDULE_DELAY=60000`: Codex waits at most 500 ms to send at exit, so a one-minute interval lost short sessions entirely. The Codex hook no longer warns that Codex sends every second.
