---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

Codex subagents are no longer dropped. A Codex subagent runs in its own thread, which Codex never starts with `SessionStart`, so Harnessforce could not tell which project its telemetry belonged to and discarded it. `harnessforce login` now adds a `SubagentStart` hook (`harnessforce hook subagent-start`, asynchronous) to Codex's `config.toml`: it registers the subagent's thread as its own session with the repository, branch and commit of the working directory, so the subagent's work is kept and linked to the same pull request and Issue as the parent session. It prints nothing, because Codex adds its output to the subagent's context. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table gains a `SubagentStart` row.
