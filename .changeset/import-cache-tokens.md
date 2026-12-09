---
"@harnessforce/cli": patch
"@harnessforce/semconv": minor
---

`harnessforce import` now sends the cache read and cache write tokens of Claude Code transcripts, and the cached input tokens of Codex rollouts, as `cache_read_tokens` and `cache_write_tokens` of the session import. Both are optional in `@harnessforce/semconv`, so a session imported before this change is still valid.
