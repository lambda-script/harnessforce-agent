---
"@harnessforce/semconv": minor
---

Export `ISSUE_SESSION_REQUESTS`, the contract of the four requests `harnessforce session` makes with the `harnessforce login`
API token (`GET /api/v1/issues/{identifier}`, `GET /api/v1/issues` with `project`, `q` and `sort`, `POST /api/v1/sessions`
and `POST /api/v1/sessions/{id}/complete`): their query and body, the statuses, the response fields the CLI reads and
the error codes. They call the same processing as the MCP tools `get_issue`, `list_issues`, `start_session` and
`complete_session`. Harnessforce checks its handlers against `openResult` of each response.
