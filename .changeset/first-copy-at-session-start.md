---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
---

The first session after updating a machine that logged in before collection presets is sent again. The session start
now waits, only while this machine has never fetched the list of repositories assigned to Projects, for the first list
(up to 5 seconds), instead of skipping the session and asking to run `harnessforce login`. The Claude Code plugin waits
up to 7 seconds for this decision; every other `harnessforce` call from the plugin keeps its 1-second limit.
