---
"@harnessforce/cli": patch
---

`harnessforce status` no longer says that Codex logs, metrics, and traces are sent from a repository that is not sent.
The local forwarder sends only the Codex sessions the hooks allowed, so status now shows the same answer for Codex as
for Claude Code.
