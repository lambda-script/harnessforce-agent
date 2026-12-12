---
"@harnessforce/semconv": patch
---

Align the contract of the four repository link requests with what the server accepts and returns. A request now accepts a `project_id` in upper case (the server reads it case-insensitively and returns it in lower case) and refuses a version or variant the server's UUID check refuses. The `repository` query accepts surrounding white space and refuses a segment made only of `.`. A Project `name` counts its code points after trimming, so a name of 100 emoji is accepted and one of 101 is not. Every request now lists `not_found` (a missing Workspace) in its `errorCodes`, and `REPOSITORY_LINK_COMMON_ERROR_CODES` lists `internal`.
