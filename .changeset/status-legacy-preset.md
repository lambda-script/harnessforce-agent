---
"@harnessforce/cli": patch
---

`harnessforce status` and `harnessforce config preset` no longer say that a machine updated from before collection
presets sends nothing. Such a machine has no preset name and still sends as it did before, so both now say that it
sends as it did before presets, with the command to choose a preset.
