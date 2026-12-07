---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

Send only from repositories this machine is allowed to send. The CLI keeps a copy of the repositories assigned to Projects, decides per repository which Workspace a session goes to, and the hooks, `harnessforce otel-headers`, `harnessforce run`, `harnessforce import`, and `harnessforce insights` follow the same decision. Adds `harnessforce check`, `harnessforce allow` (called by the hooks), and `harnessforce config` for `require-link`, `omit-config-and-usage`, `include-project`, and `exclude-repository`. `harnessforce status` shows what this machine sends from the current directory.
