---
"@harnessforce/cli": minor
---

`harnessforce hook session-start`, `post-tool-use` and `stop` now pick the key like the Claude Code plugin hook. When the Claude Code managed settings file (`managed-settings.json` and the `.json` files in `managed-settings.d/` not starting with `.`) has `HARNESSFORCE_INGEST_KEY` in `env`, the Codex hooks send with that Workspace key to that file's `HARNESSFORCE_ENDPOINT` without reading the keychain, and do not add `issue_identifier` or `source=cli`. A 401 with the Workspace key tells the user to contact a Workspace administrator. Without that key, the hooks keep using the user ingest key from the keychain. This lets an organization that distributes `/etc/codex/requirements.toml` register Codex sessions in the same Workspace as their telemetry.
