---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

Codex no longer loses a session's registration when its `SessionStart` hook fails or times out. `harnessforce login` adds a `UserPromptSubmit` hook (`harnessforce hook user-prompt-submit`, asynchronous) to Codex's `config.toml`: on the first prompt of a session, it resends the registration `SessionStart` saved when that send failed, or registers the session from the prompt's working directory when `SessionStart` saved nothing. It sends nothing when `SessionStart` already registered the session. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table now describes the `UserPromptSubmit` row for both agents.
