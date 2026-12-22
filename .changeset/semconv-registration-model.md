---
"@harnessforce/semconv": minor
---

A session registration may now carry `model` (1 to 128 characters with no whitespace), so a session of an agent that
sends no OpenTelemetry signals, such as Antigravity, can name its model without reporting token counts.
