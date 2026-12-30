---
"@harnessforce/claude-code-plugin": patch
"@harnessforce/cli": patch
---

Point the agent to `search_artifacts`, `get_metric_catalog` and `get_metric_series` for questions about merged pull
requests and the trend of cost and other metrics, in the session context and when it blocks a command that counts past
work.
