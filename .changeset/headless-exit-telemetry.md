---
"@harnessforce/claude-code-plugin": patch
"@harnessforce/cli": patch
---

A short `claude -p` or Agent SDK run now keeps its tokens and cost even when sending is slow: the run waits up to
about 3.6 seconds longer at exit than before. Run `harnessforce login` again to get the longer wait.
