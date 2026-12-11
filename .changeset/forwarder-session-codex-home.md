---
"@harnessforce/cli": patch
---

The Codex forwarder now applies to each session the `[otel]` `log_user_prompt` and `log_agent_responses` of that session's own `CODEX_HOME`, instead of the `config.toml` of the `CODEX_HOME` the forwarder happened to be started with. The Codex hook records the session's `CODEX_HOME` with its decision; a session recorded by an earlier version still uses the forwarder's own `CODEX_HOME`. Turning content off on the machine (`harnessforce config set send-content off`) still stops it for every session.
