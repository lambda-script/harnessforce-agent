---
"@harnessforce/cli": minor
---

`harnessforce otel-headers --agent codex` now also prints `"Harnessforce-Send-Content": "on"` or `"off"`, read like `harnessforce config get send-content` (`on` when `~/.harnessforce/config.json` or its `send_content` is missing). When that file cannot be read, is not a JSON object, or `send_content` is not a boolean, the header is `off` and the key is still printed with exit 0, since Codex stops sending all telemetry while the helper fails. Codex sends tool arguments and output regardless of `log_user_prompt` and `log_agent_responses`, so Harnessforce does not store content from a request whose header is `off`. `harnessforce otel-headers` for Claude Code is unchanged.
