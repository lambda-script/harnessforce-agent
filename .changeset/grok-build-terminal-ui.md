---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

Record sessions of the Grok Build terminal UI as `grok_build`. The plugin's hooks read Grok Build's input, and
`harnessforce allow` accepts `--agent grok_build`, which follows what you chose for Claude Code. The hooks in
`hooks.json` are now in shell form (`node "…/harnessforce-hook.cjs" <event>`), because Grok Build ignores `args`.
