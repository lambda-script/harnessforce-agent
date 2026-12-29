---
"@harnessforce/cli": patch
---

`harnessforce status` names each Codex hook that Codex does not run because it is not trusted, or changed
since you trusted it. Codex skips such a hook without a message, and its sessions can be missing from Harnessforce.
