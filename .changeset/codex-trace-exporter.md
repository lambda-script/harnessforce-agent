---
"@harnessforce/cli": minor
---

`harnessforce login` now also writes `[otel].trace_exporter` to the Codex `config.toml`, sending Codex traces to the ingest endpoint's `/v1/traces` with the same key, so Codex turns appear in Tracing like Claude Code's. `harnessforce logout` removes it. Run `harnessforce login` again to add it to an existing `config.toml`.
