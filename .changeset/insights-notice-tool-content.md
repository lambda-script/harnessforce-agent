---
"@harnessforce/claude-code-plugin": patch
---

`/harnessforce:insights` no longer says that what the agent reads does not go to Harnessforce. It now says
that what the agent reads is not part of the analysis results, and that, like any other work in the
session, it is sent to Harnessforce as tool content when the session sends content and the Workspace
stores it.
