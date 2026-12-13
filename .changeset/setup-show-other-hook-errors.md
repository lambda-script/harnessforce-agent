---
"@harnessforce/claude-code-plugin": patch
---

Setup no longer stops at, or hides, the errors that other plugins' hooks show. It shows each such error as it appeared, names the plugin and the hook that raised it, and says that it is not a failure of Harnessforce setup.
