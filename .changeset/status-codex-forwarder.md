---
"@harnessforce/cli": patch
---

`harnessforce status` no longer says that Codex logs, metrics, and traces are sent from a repository that is not sent
on a machine whose Codex sends through the local forwarder. The forwarder sends only the Codex sessions the hooks
allowed, so status shows the same answer for Codex as for Claude Code there. On a machine whose Codex `[otel]` still
sends to Harnessforce directly, status keeps saying that Codex telemetry is sent from every repository.
