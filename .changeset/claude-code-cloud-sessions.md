---
"@harnessforce/claude-code-plugin": minor
---

Record Claude Code cloud sessions (`claude --cloud`, claude.ai/code, routines) without installing the CLI in the VM.
When `CLAUDE_CODE_REMOTE=true`, the hooks read no key, send without `Authorization` to the build's ingest through
the environment's proxy and CA, so the network secret of the environment authenticates them, and send only what
the metadata preset sends. Without the network secret, the first hook that gets 401 shows one line and the session
goes on. Sessions on a machine send as before.
