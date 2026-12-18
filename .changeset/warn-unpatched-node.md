---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

`harnessforce status` and the SessionStart warning of the Claude Code plugin and the Codex hook now say in one line when they run on a Node.js with unfixed security issues (before 22.24.0, 24.24.0 or 26.15.1, or a major that is no longer maintained, such as 18 and 20), and name the version to update to. Nothing stops: sessions are still registered. The `engines` of `@harnessforce/cli` now allow only the fixed lines (`^22.24.0 || ^24.24.0 || >=26.15.1`). Node.js 26.15.0 and earlier 26.x contain CVE-2026-143945, a memory corruption in V8's `JSON.parse` that the CLI and the hooks call on input from the agent and the server.
