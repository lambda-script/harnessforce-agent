---
"@harnessforce/claude-code-plugin": patch
---

The plugin's setup, status and import now ask for CLI 0.13.0 or later. They asked for 0.12.0, which was never published to npm, so a terminal on CLI 0.11.0 was told to update to a version it could not install.
