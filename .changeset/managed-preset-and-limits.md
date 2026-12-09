---
"@harnessforce/cli": minor
---

On macOS and Linux, the CLI reads `/etc/harnessforce/managed.json`. Its `preset` narrows the preset screen, `harnessforce login --preset` and `harnessforce config preset` to that one preset, and a machine with another preset sends nothing until it chooses it. Its `workspaces` (GitHub owner to Workspace id) makes repositories of that owner send to that Workspace only. A file that cannot be read stops sending. The preset screen and `harnessforce status` list what this machine sends that cannot be stopped and what never reaches Harnessforce, for the agents found on it and its OS.
