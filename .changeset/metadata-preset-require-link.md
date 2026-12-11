---
"@harnessforce/cli": minor
---

The metadata preset now starts from sending nothing: choosing it for the first time turns `require-link` on and `plugin-auto-update` off, so only the repositories you link on this machine with `harnessforce link` are sent and the plugins stay on the installed release. The team preset keeps `require-link` off and `plugin-auto-update` on. As before, these two values are set only the first time a preset is chosen and are never changed by choosing a preset again; a machine that already chose metadata keeps its values and can turn them with `harnessforce config set require-link on` and `harnessforce config set plugin-auto-update off`.

`harnessforce status` and `harnessforce config preset` now show what the chosen preset sets for `require-link`, `omit-config-and-usage` and `plugin-auto-update`, the command that matches a value that differs, and the `plugin-auto-update` choice itself (`--json` adds `collection.choices.plugin_auto_update`, `collection.preset.first_choice` and `collection.preset.first_choice_differences`).
