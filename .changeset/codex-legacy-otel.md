---
"@harnessforce/cli": minor
---

On a machine that logged in to Codex before the local forwarder, the first run of the new CLI (any command except `login` and `logout`, hooks included) points the Codex `[otel]` exporters at the forwarder, removes a plaintext key and the retired `otel-headers --agent codex` helper, and keeps the content settings and every value that is not Harnessforce's. It registers nothing with the OS: the hooks and the helper start the forwarder. It changes nothing when `[otel]` holds only the content settings, when the destination cannot be read, or when a value that is not Harnessforce's would change.
