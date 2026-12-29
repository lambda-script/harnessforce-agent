---
"@harnessforce/claude-code-plugin": patch
---

The plugin meets more rules of the Claude plugin directory. It now needs Claude Code 2.1.139 or later, because its
hooks start `node` with `args`. A permission wait is now seen through the `Notification` hook, so a permission
prompt you answer within about 6 seconds is neither sent as a wait nor counted in `permission_requests`. The Grok
Build terminal UI reads its hooks from `.grok-plugin/plugin.json`.
