---
"@harnessforce/cli": minor
---

The npm package carries the list of attributes the Codex forwarder sends as `dist/forward-attributes.json`, so Harnessforce can check it against what the server reads. The forwarder now also sends `codex.conversation_starts` with only `event.name` and `conversation.id`, and the `model` of `codex.skill_invocation`. It no longer sends `error.message` of `codex.websocket_request`, which nothing reads.
