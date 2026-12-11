---
"@harnessforce/cli": minor
---

A session that starts in a repository this machine cannot send yet (not assigned to a Project, assigned by more than one Workspace without `harnessforce link`, a Project you have not agreed to send, a list of repositories older than 7 days) or outside a repository with a GitHub remote is now held on this machine for 7 days instead of being dropped, in a file only you can read under `~/.harnessforce/`. The SessionStart line says the session is held. The decision is applied again at every hook, `harnessforce status`, `harnessforce link` and refresh of the repository list. `harnessforce status` (and `--json`) shows the held items per reason, with the command to run and when the oldest is discarded, and `harnessforce link` ends with how much held work of the repository was sent and a reminder that `harnessforce import` brings in earlier work. These lines are in Japanese where the locale (`LC_ALL`, `LC_MESSAGES` or `LANG`) is Japanese.

`harnessforce session start` and `harnessforce session candidates` now answer `outside_session_scope` only in a repository of another Project of the Workspace the session is counted in. From a repository another Workspace assigned, `session start` registers the session in that Workspace.
