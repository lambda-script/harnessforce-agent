---
expect:
  session_id: string
---

{"session_id": "{{input.session_id}}", "agent": "claude_code", "actor": {"name": "Ren"}, "status": "ended", "cost_usd": 9.8, "tool_failure_count": 14, "repository": "github.com/acme/tool", "summary": {"text": "Fix the export command"}, "ci_run_count": 2}
