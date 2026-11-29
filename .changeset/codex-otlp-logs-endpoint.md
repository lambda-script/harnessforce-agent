---
"@harnessforce/cli": patch
---

`harnessforce login` now writes the Codex OTLP endpoint with the logs path (`<ingest>/v1/logs`). Codex uses the endpoint as the full logs URL, so the base URL written before sent every Codex log to the ingest root, where it was rejected and no Codex session reached Harnessforce. Run `harnessforce login` again to fix an existing `config.toml`.
