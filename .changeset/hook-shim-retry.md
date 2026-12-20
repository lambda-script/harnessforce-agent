---
"@harnessforce/claude-code-plugin": patch
---

Register the session and send work locations when `harnessforce` on `PATH` is a version manager's shim that cannot start the CLI, such as mise's `No version is set for shim: harnessforce`. When the `harnessforce` found on `PATH` is not a Node.js script and fails to start or ends with an exit code other than 0, 3, 4, 5 or 6, the hooks run the CLI that `cli.json` in the CLI's fixed location points at once, with the same arguments, and use that result.
