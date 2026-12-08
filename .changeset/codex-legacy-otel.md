---
"@harnessforce/cli": minor
---

On a machine that logged in to Codex before the local forwarder, the first run of the new CLI (any command except `login` and `logout`, hooks included) points the Codex `[otel]` exporters at the forwarder, removes a plaintext key and the retired `otel-headers --agent codex` helper, records the Harnessforce destination in `~/.harnessforce/config.json` for the forwarder, and says so once at the next Codex session start. It changes only `[otel]`, keeps the content settings and every value that is not Harnessforce's, and registers nothing with the OS: the hooks and the helper start the forwarder. It changes nothing when Codex is not a selected agent, when `[otel]` holds only the content settings, when the destination cannot be read, or when a value that is not Harnessforce's would change.
