---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

Keep the hooks and Claude Code's `otelHeadersHelper` working after switching Node.js versions. The CLI keeps a launcher in a fixed location (`~/.local/share/harnessforce/bin`, or `%LOCALAPPDATA%\harnessforce\bin` on Windows), `harnessforce login` writes its absolute path into `otelHeadersHelper` and the Codex hooks, and the plugin hooks fall back to it when `harnessforce` is not on `PATH`. The plugin now warns at session start when it cannot find the CLI or when Claude Code cannot run `otelHeadersHelper`, and `harnessforce status` shows the CLI the hooks use and rewrites an `otelHeadersHelper` that names `harnessforce` to the launcher.
