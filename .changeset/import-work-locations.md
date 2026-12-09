---
"@harnessforce/cli": minor
---

`harnessforce import` now sends the work locations of a Claude Code session that moved to other branches, so that a
session started on `main` that cut a branch midway links to that branch's pull request. It reads the `gitBranch` of
the user and assistant lines while their `cwd` stays at or under the session's starting directory (from the first
line outside it on, it reads none, so a branch of a repository outside that directory is never sent), leaves out a
detached `HEAD`, keeps the 10 newest branches, pairs each with the session's repository and sends them to `POST /v1/sessions/locations` with the user ingest key after the sessions. It sends them
on every run, so sessions imported by an earlier version get them too. Paths, commits and file names are not sent.
Codex sessions send none, because a rollout records the branch only once.
