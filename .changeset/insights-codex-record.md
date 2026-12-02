---
"@harnessforce/cli": minor
---

`harnessforce insights record` accepts Codex sessions as evidence. A proposal takes the agent of its evidence
sessions (all of one agent), and a Codex proposal is limited to the user and repository scopes and to Codex's
configuration: agent, command and CLAUDE.md changes, and `usage.kind=model_choice`, are rejected. Its application is
detected with the Codex configuration collection based in `~/.codex` (not `CODEX_HOME`), its counts are sent with the Codex
session it is attributed to, and its before and after compare Codex sessions (`compactions` for frequent compaction).
