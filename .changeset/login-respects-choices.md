---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

`harnessforce login` asks in a terminal for what it does not yet know (`--send-content on|off`, `--mcp on|off`), and outside a terminal writes only the choices passed as flags, says what is missing and ends. Login rewrites only Harnessforce's values: a plugin turned off, `autoUpdate`, another OTLP endpoint or headers helper, and every other setting stay as they are, and login says which of its values it left to you. It shows the change of each file before writing, writes every file or none, writes nothing when a file would change outside Harnessforce's values, and leaves a file without changes untouched, so a second login changes nothing. `--dry-run` shows the change without asking for credentials or writing. Login writes settings only for the agents found on the machine, and the Codex `[mcp_servers.harnessforce]` only when the MCP server is on. On a machine that sends no content, it writes the four Claude Code `OTEL_LOG_*` as `0` and the Codex `log_user_prompt` and `log_agent_responses` as `false`.

The Codex hooks and the Claude Code plugin send the session registration with `send_configuration`, written from the machine's choices. A machine that logged in before you could choose keeps sending as it did (`session_context: full` and the MCP server are recorded as its defaults), and `harnessforce status` and the next session start each show once how to choose again.
