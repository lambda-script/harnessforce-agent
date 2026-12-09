---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
---

The first session after updating a machine that logged in before collection presets is sent again. While this machine
has never fetched the list of repositories assigned to Projects, the session start and `harnessforce otel-headers` start
fetching it in the background and wait for it up to 5 seconds after the fetch starts, instead of skipping the session
and asking to run `harnessforce login`. A machine that cannot fetch the list (offline) waits only when a fetch starts, at
most once every 5 minutes. A Claude Code process that started before the first list arrived starts sending once
`harnessforce otel-headers` runs again after the list arrives. The Claude Code plugin waits up to 7 seconds for this
decision; every other `harnessforce` call from the plugin keeps its 1-second limit.
