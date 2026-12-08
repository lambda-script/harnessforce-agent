---
"@harnessforce/semconv": minor
---

Export `REPOSITORY_LINK_REQUESTS`, the contract of the four requests `harnessforce link` and `harnessforce status` make
(`GET /api/v1/cli/repository-status`, `POST /api/v1/projects`, `PUT /api/v1/repositories/{id}/project` and
`POST /api/v1/repositories/{id}/assignment-requests`): their query and body, the statuses, the response fields the CLI
reads and the error codes. `RepositoryStatusResponseSchema` is the status response on its own. Harnessforce checks its
handlers against `openResult` of each response.
