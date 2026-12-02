---
"@harnessforce/claude-code-plugin": minor
---

Codex gets `$harnessforce:propose-improvements`: the plugin lists the `propose-improvements` skill for Codex, keeps it out of
the skills Codex's model picks by itself (`agents/openai.yaml`), and the skill runs the same steps as
`/harnessforce:insights` with `summarize.mjs --agent codex`, making suggestions for Codex's configuration (`AGENTS.md`,
`.agents/skills`, `config.toml`, `hooks.json`) from Codex sessions only. `summarize.mjs` takes `--agent claude_code|codex`
(default `claude_code`) and stops with the required CLI version line before running `harnessforce insights` when the CLI
is older.
