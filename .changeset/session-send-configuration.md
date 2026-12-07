---
"@harnessforce/semconv": minor
---

The session registration and session import schemas accept an optional `send_configuration`: which OTLP signals the machine sends for
the session (`otlp.logs`, `otlp.traces`, `otlp.metrics`), which content categories it sends (`content.prompts`,
`content.model_and_tools`), and whether it sends config snapshots and usage summaries (`config_and_usage`).
Harnessforce uses it to show "not collected with this machine's configuration" apart from zero. No client sends
it yet. `SendConfigurationSchema` and the `SendConfiguration` type are exported.
