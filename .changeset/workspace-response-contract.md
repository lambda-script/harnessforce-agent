---
"@harnessforce/semconv": minor
---

Export `WorkspaceResponseSchema` and the `WorkspaceResponse` type: the fields the agent reads from the `GET /api/v1/workspace`
response (`session_import_days` and `content`), with `CONTENT_VISIBILITIES` and `CONTENT_RETENTION_DAYS` for the values of
`content`. Harnessforce checks its handler against `openResult(WorkspaceResponseSchema)`, which allows unknown fields.
