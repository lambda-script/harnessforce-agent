---
"@harnessforce/semconv": minor
---

Add `SESSION_RESEND_REQUESTS`, the contract of the Read API's `GET /api/v1/sessions` that `harnessforce import --resend`
will read: the `from`, `to`, `limit` and `cursor` query, and each session's `agent` and `agent_session_id` with
`next_cursor`. Harnessforce checks its handler against it, and the CLI uses it to tell which sent sessions Harnessforce
does not have.
