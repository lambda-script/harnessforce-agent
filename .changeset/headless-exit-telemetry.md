---
"@harnessforce/claude-code-plugin": patch
---

A short `claude -p` or Agent SDK run now loses its tokens and cost less often: the plugin keeps the session open for
about one more second at exit, so that Claude Code can finish sending its telemetry.
