---
"@harnessforce/claude-code-plugin": minor
"@harnessforce/cli": patch
---

`/harnessforce:setup` and Codex's `$harnessforce:setup` connect first with `harnessforce login --connect-only`, then show one screen with the presets, what each sends, what cannot be stopped and what never reaches Harnessforce, and ask once for a preset (and a second time for the Projects when the Workspace has more than one). They write the settings with `harnessforce login --preset`, import past sessions only with the team preset, and no longer ask whether to send content on its own. `harnessforce login --connect-only` lists the Projects to choose from when there are two or more.
