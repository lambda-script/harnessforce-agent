---
"@harnessforce/cli": minor
---

`harnessforce config set mcp on` and `off` apply to Claude Code and Codex at once, without logging in again and without changing the ingest key, and print the steps that remain. When the `harnessforce-mcp` plugin cannot be installed, nothing is changed. `harnessforce status` shows the MCP server each agent uses, how to check its login and Project, and how to read another Project. A failed `harnessforce login` now says whether this machine could not reach Harnessforce, Harnessforce failed, or it refused the login, and what to do next.
