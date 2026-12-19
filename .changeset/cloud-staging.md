---
"@harnessforce/claude-code-plugin": patch
---

Send a Claude Code cloud session to the Harnessforce environment that the cloud environment's `HARNESSFORCE_URL`
names, such as staging, and send nothing when it names a host outside Harnessforce. Stop showing the outdated
Node.js warning in cloud sessions, where nothing in the session can change the Node.js that runs the hooks.
