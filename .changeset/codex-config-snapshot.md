---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

Codex sessions now send their config snapshot, so the Harness inventory counts the skills, rules, hooks, MCP servers, models and permissions Codex sessions run with, like Claude Code's. `harnessforce hook session-start` and `harnessforce hook subagent-start` collect what Codex reads: `AGENTS.md` (or `AGENTS.override.md`) in `CODEX_HOME` and at the repository root, skills in `.agents/skills` and `.codex/skills`, `config.toml` and `hooks.json` of the user layer, of `/etc/codex` (with `managed_config.toml` and the hooks of `requirements.toml`) and of a trusted project, and the enabled plugins as their manifest declares them. Like Claude Code's snapshot, it holds only names and hashes: header values, environment values, arguments, URL queries and the OAuth client secret are left out of the hashes. Hooks and permissions are named after their file (`config.toml:SessionStart`, `config.toml:permissions`) so they do not merge with Claude Code's settings. No new hook is needed. The `using-harnessforce` table now says both agents send the snapshot.
