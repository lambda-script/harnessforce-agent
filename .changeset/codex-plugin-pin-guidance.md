---
"@harnessforce/cli": patch
---

After writing the Codex configuration, `harnessforce login` now shows how to pin the Harnessforce plugin for Codex: run `codex plugin marketplace remove harnessforce-agent`, then `codex plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@<version>` with the version `codex plugin list` shows. In our check, Codex 0.172.0 reinstalled the plugin at startup after the marketplace changed. The line comes after the plugin install line, and the MCP login line now follows both.
