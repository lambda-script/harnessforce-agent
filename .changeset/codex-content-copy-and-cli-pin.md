---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
---

Say what the implementation does after `send-content off`: Codex still emits tool arguments and output, and the local forwarder removes them before sending. Setup now also shows how to install a chosen CLI version instead of `@latest`.
