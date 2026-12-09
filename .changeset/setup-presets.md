---
"@harnessforce/cli": minor
---

`harnessforce login` asks for a preset (metadata or team) and, when the Workspace has more than one Project, for the Projects to send. Elsewhere it needs `--preset` and `--projects`, and writes nothing without them. `--connect-only` logs in and shows the presets without writing agent settings, and the next `harnessforce login` within an hour does not log in again. `harnessforce config preset`, `config get|set agents` and `config get|set mcp` choose the same values, and `harnessforce status` shows the preset and how this machine differs from it.
