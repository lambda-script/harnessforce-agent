---
"@harnessforce/cli": patch
---

`harnessforce status` now shows how the Codex forwarder was started (`helper`, `login`, or the hook event) and, on Linux and macOS, how many Codex processes it serves. When the forwarder is not running it shows the last reason in `forward.log` (for example, that another process uses the port), and it shows the helper interval when `headers_helper_refresh_interval_ms` is not the one login writes.
