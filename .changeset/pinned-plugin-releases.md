---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

`harnessforce config set plugin-auto-update off` pins the Harnessforce plugin at once to the release of the installed version: the Claude Code marketplace gets `autoUpdate: false` and the commit of the release tag as `source.ref` (the tag name before Claude Code 2.1.324), and the Codex marketplace is added again with that tag as `--ref`. `on` removes the pin. Releases before 0.10.0 cannot be pinned, because their marketplace names no version. `harnessforce login` now writes `autoUpdate` and `source.ref` only when the entry has no `autoUpdate` boolean, so a value you set in `/plugin` stays, and `harnessforce login --plugin-version <version>` pins the machine to that release. On a pinned machine the plugin's update lines name `harnessforce login --plugin-version`, and the CLI names the plugin update when the plugin is older than the oldest version it supports, including plugins that pass no version.
