---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

`harnessforce insights` takes `--agent claude_code|codex`, which limits the "Not enough data" lines and the
before and after of previous suggestions to that agent. `sufficient` in `--json` is now an object with
`claude_code` and `codex`, each `true` when 10 or more sessions of that agent were analyzed, and the
"Not enough data" line is shown for each agent ("Suggestions for Claude Code need at least 10", "Suggestions
for Codex need at least 10"). The line "Suggestions are made from Claude Code sessions only" is gone. Suggestion
records and each element of `followups` now carry `agent`. `/harnessforce:insights` passes
`--agent claude_code` and needs CLI 0.10.0 or later.
