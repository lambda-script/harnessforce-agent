---
"@harnessforce/cli": minor
---

Record Codex cloud tasks with `harnessforce collect`. Run `harnessforce collect setup codex` in the environment's setup
script: it marks the VM, starts `harnessforce collect --watch`, writes a `BASH_ENV` script that restarts it, and points
git's `core.hooksPath` at hooks that keep running the repository's own hooks and record each commit. The collector
reads the Codex rollouts and sends the registration, work locations and commits, and the session summary (model,
tokens, tool calls) to the build's ingest through the environment's proxy, with `HARNESSFORCE_INGEST_KEY` (a network
secret placeholder) as the key. It never reads the keychain or `HARNESSFORCE_ENDPOINT`, sends what the metadata preset
sends, and never stops the task. On a machine without the cloud marker it does nothing.
