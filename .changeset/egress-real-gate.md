---
"@harnessforce/cli": patch
---

Run the real-agent egress tests (`pnpm egress:real`) before each release, every week with the latest Claude Code and Codex, and on pull requests that change them. New scenarios cover content variables that a repository turns on, a session that moves to a repository of another workspace, and two `CODEX_HOME` directories.
