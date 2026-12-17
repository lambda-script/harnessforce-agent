---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": patch
---

`harnessforce status` now says in one line what this machine sends from the current repository, where, and why, and prints it with exit code 0 even when you are not logged in or the keychain cannot be read (`--json` still exits 1 there). On a machine that sends nothing because no preset is chosen, `harnessforce config get send-content` now prints `off` instead of `on`. What is sent has not changed.
