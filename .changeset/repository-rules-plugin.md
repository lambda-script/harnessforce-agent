---
"@harnessforce/claude-code-plugin": minor
---

At session start, build the rules of the repository in the background with your own agent when its rules or tool settings changed, and send them with the config snapshot. This uses your agent's usage allowance once per change; `harnessforce config set repository-rules off` stops it. Needs CLI 0.18.0.
