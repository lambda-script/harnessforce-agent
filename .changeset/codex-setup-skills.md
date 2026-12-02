---
"@harnessforce/claude-code-plugin": minor
---

Codex gets `$harnessforce:setup`, `$harnessforce:status`, `$harnessforce:import` and `$harnessforce:help`, skills
under `codex/skills/` that only Codex reads. `$harnessforce:setup` runs the steps of `/harnessforce:setup` for Codex:
it asks for approval before each CLI command it runs outside Codex's sandbox, runs `harnessforce config set
send-content` and `harnessforce login` as one command, tells you to restart Codex, trust the hooks and run `codex mcp
login harnessforce`, and confirms the first event when you run it again in the new session. `status`, `import` and
`help` run only when you type them. `record-session` now points Codex users whose hook is not running to
`$harnessforce:setup`. Hooks and the MCP server stay where `harnessforce login` writes them in Codex's `config.toml`, so
a machine set up before needs no change.
