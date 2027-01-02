---
"@harnessforce/cli": minor
---

In a Claude Code cloud session, `harnessforce recordings upload` no longer needs a login: it sends the recording only when the cloud ingest key in the environment's network secret allows recordings, and otherwise prints why and exits 0. Sending from a cloud session has not yet been confirmed against Harnessforce.
