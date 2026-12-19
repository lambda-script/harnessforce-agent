---
"@harnessforce/claude-code-plugin": minor
---

Claude Code now installs the `harnessforce` and `harnessforce-mcp` plugins from the folders `distribution/harnessforce` and `distribution/harnessforce-mcp` of the repository, at the tag of the release, instead of from npm. The folders hold the same build that npm has, so a machine that installed the plugins from npm keeps its sessions sent after the update. Codex still installs them from npm.

The plugins are shown as "Harnessforce Observability" (`harnessforce`) and "Harnessforce" (`harnessforce-mcp`). Their identifiers do not change.

The `harnessforce` plugin takes an optional ingest key in its settings (`ingest_key`, kept in the OS keychain, and `ingest_endpoint`), for machines without `harnessforce login` such as cloud sessions. The hooks use a Workspace key from managed settings first, then this key, then the key of `harnessforce login`. A value that a repository's `.claude/settings.json` or `.claude/settings.local.json` also writes in `env` is ignored.
