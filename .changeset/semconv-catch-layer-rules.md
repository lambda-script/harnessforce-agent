---
"@harnessforce/semconv": minor
---

Add `repository_rules` to the config snapshot (`RepositoryRulesSchema`): the globs, regular expressions, counts and
identifiers that `harnessforce rules build` makes for a repository, with `CHECK_KINDS`, `CHANGE_CLASSES`,
`COVERAGE_REPORT_FORMATS` and `REPOSITORY_RULES_MAX_BYTES`. Add the session usage summary fields of
`collector_version` 0.2.0: `pre_push_checks`, `agent_pushes`, `rule_detectors`, `local_stops`, `secrets`,
`local_coverage` and `limit_hits`. All are optional, so summaries and snapshots without them stay valid.
