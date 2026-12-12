---
"@harnessforce/cli": minor
"@harnessforce/semconv": minor
---

`harnessforce import` now finds the repository of each line of a record when it imports it, instead of dropping the lines that leave the directory the session started in. A deleted worktree counts as the checkout that held it. Only the lines in repositories this machine sends to give work locations and commits, and a session that starts outside a repository is counted under the first repository it worked in.

From the commit summary line that `git commit` prints (`[<branch> <short SHA>]`) in a Claude Code Bash result or a Codex command, `harnessforce import` takes the commit and resolves it to the full SHA in the repository. Nothing else of the output is read, kept or sent. A commit made with `git commit -q` prints no such line and is not found.

A session's cost goes to one Workspace: the one its starting repository is sent to, or else the first one it worked in. Another Workspace whose repository the session worked in gets the session's registration, work locations and commits, without tokens or model. A session that worked only in repositories that are not sent is not imported; the end of `harnessforce import` lists, per repository, how many sessions were imported, linked from another repository's session, or not sent and why. The list is in Japanese where the locale (`LC_ALL`, `LC_MESSAGES` or `LANG`) is Japanese.

Each imported session now carries `models`: the input, output and cache tokens of each model it used. A session work location carries `commits`.
