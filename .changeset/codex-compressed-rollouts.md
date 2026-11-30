---
"@harnessforce/cli": minor
---

`harnessforce import` and `harnessforce insights` now read Codex rollouts compressed to `.jsonl.zst` when the Node.js running them can decompress zstd (22.15 or later, 23.8 or later on 23.x). A compressed rollout next to a plain one of the same name is skipped, as Codex does. On an older Node.js, `harnessforce import` still counts them, and the message now names the Node.js version and the versions that can read them.
