---
"@harnessforce/claude-code-plugin": patch
---

Declare the hosts the plugin reaches in `network.hosts` of `plugin.json`, so `claude plugin validate --strict` and a marketplace review no longer read the hooks and skills as sending to undeclared hosts.
