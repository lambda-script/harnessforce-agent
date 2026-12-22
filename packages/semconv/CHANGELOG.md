# @harnessforce/semconv

## 0.11.0

### Minor Changes

- 61b3b0b: Add `search_artifacts`, `get_metric_catalog` and `get_metric_series` to `MCP_AGENT_TOOLS`, with the inputs the agent
  sends and the result fields it reads.
- 0242ed1: Add `antigravity`, `opencode` and `grok_build` to the `agent` of every schema (listed in `AGENTS`), and `cloud` to the
  `source` of a session import (listed in `IMPORT_SOURCES`), so Harnessforce can tell sessions of those agents and
  sessions imported from the cloud apart from the rest.
- c1bfe48: Add `repository_rules` to the config snapshot (`RepositoryRulesSchema`): the globs, regular expressions, counts and
  identifiers that `harnessforce rules build` makes for a repository, with `CHECK_KINDS`, `CHANGE_CLASSES`,
  `COVERAGE_REPORT_FORMATS` and `REPOSITORY_RULES_MAX_BYTES`. Add the session usage summary fields of
  `collector_version` 0.2.0: `pre_push_checks`, `agent_pushes`, `rule_detectors`, `local_stops`, `secrets`,
  `local_coverage` and `limit_hits`. All are optional, so summaries and snapshots without them stay valid.
- 473132f: Add the host attribute (`HostAttributeSchema`, `/v1/hosts`) and the host metric (`HostMetricSchema`,
  `/v1/hosts/metrics`) that the host measuring process sends, as `host-attribute` and `host-metric` in `SCHEMAS`, with
  `HOST_KINDS` (`workstation`, `vps`, `cloud_vm`). A session registration's `send_configuration` may now carry
  `host_metrics` (`on`, `off`, `windows`, `container`, listed in `HOST_METRICS_STATES`), so Harnessforce can tell a
  machine that does not measure its host from one that sent nothing.
- bd7a49c: A session registration may now carry `model` (1 to 128 characters with no whitespace), so a session of an agent that
  sends no OpenTelemetry signals, such as Antigravity, can name its model without reporting token counts.
- cf8e8ba: Add `SessionWaitSchema` (`session-wait`) and `SessionTurnSchema` (`session-turn`) to `SCHEMAS`. A session wait is the
  start or end of a time the agent waits for a person (`kind` `permission` or `turn`, `edge` `start` or `end`), and only a
  permission start may carry `tool_name`. A session turn is what one turn ended with: the context used and its window, up
  to 20 compactions, up to 100 attachments by kind and size, and up to 4 usage limit windows. Neither carries a prompt, a
  response, a command, a path, a file name or the input of a tool.

## 0.10.0

### Minor Changes

- 28fc8ef: Add `SESSION_RESEND_REQUESTS`, the contract of the Read API's `GET /api/v1/sessions` that `harnessforce import --resend`
  will read: the `from`, `to`, `limit` and `cursor` query, and each session's `agent` and `agent_session_id` with
  `next_cursor`. Harnessforce checks its handler against it, and the CLI uses it to tell which sent sessions Harnessforce
  does not have.

## 0.9.0

### Minor Changes

- 5901aa8: `MCP_AGENT_TOOLS` adds the read tools that the session context names for questions about past work: `list_sessions`, `aggregate_sessions`, `get_session`, `search_logs` and `list_evaluations`.

## 0.8.0

### Minor Changes

- 946c1cd: `harnessforce import` now finds the repository of each line of a record when it imports it, instead of dropping the lines that leave the directory the session started in. A deleted worktree counts as the checkout that held it. Only the lines in repositories this machine sends to give work locations and commits, and a session that starts outside a repository is counted under the first repository it worked in.
  
  From the commit summary line that `git commit` prints (`[<branch> <short SHA>]`) in a Claude Code Bash result or a Codex command, `harnessforce import` takes the commit and resolves it to the full SHA in the repository. Nothing else of the output is read, kept or sent. A commit made with `git commit -q` prints no such line and is not found.
  
  A session's cost goes to one Workspace: the one its starting repository is sent to, or else the first one it worked in. Another Workspace whose repository the session worked in gets the session's registration, work locations and commits, without tokens or model. A session that worked only in repositories that are not sent is not imported; the end of `harnessforce import` lists, per repository, how many sessions were imported, linked from another repository's session, or not sent and why. The list is in Japanese where the locale (`LC_ALL`, `LC_MESSAGES` or `LANG`) is Japanese.
  
  Each imported session now carries `models`: the input, output and cache tokens of each model it used. A session work location carries `commits`.

### Patch Changes

- b16b88d: Align the contract of the four repository link requests with what the server accepts and returns. A request now accepts a `project_id` in upper case (the server reads it case-insensitively and returns it in lower case) and refuses a version or variant the server's UUID check refuses. The `repository` query accepts surrounding white space and refuses a segment made only of `.`. A Project `name` counts its code points after trimming, so a name of 100 emoji is accepted and one of 101 is not. Every request now lists `not_found` (a missing Workspace) in its `errorCodes`, and `REPOSITORY_LINK_COMMON_ERROR_CODES` lists `internal`.

## 0.7.0

### Minor Changes

- 2255334: `harnessforce import` now sends the cache read and cache write tokens of Claude Code transcripts, and the cached input tokens of Codex rollouts, as `cache_read_tokens` and `cache_write_tokens` of the session import. Both are optional in `@harnessforce/semconv`, so a session imported before this change is still valid.
- 9c9e330: Export `ISSUE_SESSION_REQUESTS`, the contract of the four requests `harnessforce session` makes with the `harnessforce login`
  API token (`GET /api/v1/issues/{identifier}`, `GET /api/v1/issues` with `project`, `q` and `sort`, `POST /api/v1/sessions`
  and `POST /api/v1/sessions/{id}/complete`): their query and body, the statuses, the response fields the CLI reads and
  the error codes. They call the same processing as the MCP tools `get_issue`, `list_issues`, `start_session` and
  `complete_session`. Harnessforce checks its handlers against `openResult` of each response.
- 7b0a42b: Export `REPOSITORY_LINK_REQUESTS`, the contract of the four requests `harnessforce link` and `harnessforce status` make
  (`GET /api/v1/cli/repository-status`, `POST /api/v1/projects`, `PUT /api/v1/repositories/{id}/project` and
  `POST /api/v1/repositories/{id}/assignment-requests`): their query and body, the statuses, the response fields the CLI
  reads and the error codes. `RepositoryStatusResponseSchema` is the status response on its own. Harnessforce checks its
  handlers against `openResult` of each response.
- 0ad918f: The session registration and session import schemas accept an optional `send_configuration`: which OTLP signals the machine sends for
  the session (`otlp.logs`, `otlp.traces`, `otlp.metrics`), which content categories it sends (`content.prompts`,
  `content.model_and_tools`), and whether it sends config snapshots and usage summaries (`config_and_usage`).
  Harnessforce uses it to show "not collected with this machine's configuration" apart from zero. No client sends
  it yet. `SendConfigurationSchema` and the `SendConfiguration` type are exported.
- e763773: Export `WorkspaceResponseSchema` and the `WorkspaceResponse` type: the fields the agent reads from the `GET /api/v1/workspace`
  response (`session_import_days` and `content`), with `CONTENT_VISIBILITIES` and `CONTENT_RETENTION_DAYS` for the values of
  `content`. Harnessforce checks its handler against `openResult(WorkspaceResponseSchema)`, which allows unknown fields.

## 0.6.1

### Patch Changes

- 3dde9c0: Point the npm package homepage and the README link at https://harnessforce.dev.

## 0.6.0

### Minor Changes

- f264c11: Add the MCP agent contract: the tools the plugin calls by name (`get_issue`, `start_session`, `complete_session`, `list_issues`), their closed input schemas and examples, the result fields the plugin reads, the error codes it branches on, and the `q` it sends. `openResult` opens a result schema so that Harnessforce can check its tool results without rejecting fields it adds.

## 0.5.0

### Minor Changes

- 1d367ab: Harnessforce calls the record of an agent's work on an Issue a Session, and the agent's own session ID the agent session ID.
  
  - The session registration, session import, session work location, config snapshot, analysis report and session usage summary schemas name the agent's session ID `agent_session_id` instead of `session_id`. The ingest event uses the event types `session.started` and `session.completed` and the entity type `session` instead of `run.started`, `run.completed` and `run`.
  - The SessionStart hooks add `harnessforce agent_session_id: <agent_session_id>` to the context instead of `harnessforce session_id: <session_id>`.
  - The `record-run` skill is now `record-session`. It registers the Session with the MCP tool `start_session` (input `agent_session_id`) and closes it with `complete_session` (input `session_id`), which replace `start_run` and `complete_run`.
  - `harnessforce tune --json` writes `agent_session_id` for each analyzed session, and `harnessforce tune record` takes `evidence_agent_session_ids` and writes `attributed_agent_session_id`. `harnessforce top --json` writes `agent_session_id`.
  - `/harnessforce:setup` says "Your first session arrived." when step 5 is done.

## 0.4.0

### Minor Changes

- 343f205: The `ingest-event` schema now requires `project_key`, as the Event table of the semantic conventions does.
  
  A token's length is now counted in Unicode code points by every validator. The limit is part of the token
  `pattern` instead of `maxLength`, so a validator that counts `maxLength` in UTF-16 code units (TypeBox's
  `Value.Check`, for one) no longer rejects a 256 code point token of astral characters.

## 0.3.0

### Minor Changes

- 1387922: Remove what Harnessforce no longer accepts: the `hf.milestone.id`, `hf.plan.id` and `hf.plan.version` attributes, the `plan.updated`, `decision.recorded` and `release.published` event types, and the `ingest-issue` schema (`IngestIssueSchema`, `IngestIssue`, `STATUS_CATEGORIES`). The attributes and event types now match the semantic conventions and `activity_events`.
- a8d81f3: Link runs to the pull requests of the branches a session moves to. The Claude Code plugin hooks (`CwdChanged`, `Stop`, and `PostToolUse` for `Write` and `Edit`) and the Codex hooks (`harnessforce hook post-tool-use` for `apply_patch` and `harnessforce hook stop`) record the repository and branch of each Git working tree the session works in, and send them to `/v1/sessions/locations` at the end of a turn in which they changed. Only the agent, the session ID and up to 10 pairs of repository and branch are sent, never paths, commits, file names or the content of edits. `harnessforce init` now writes the two Codex hooks too; run it again and trust the hooks in `/hooks`. `@harnessforce/semconv` adds the `session-work-location` schema.

## 0.2.0

### Minor Changes

- 7506e88: Follow the retirement of Plan, Decision, Definition of Done, native Issue creation and usage limits in Harnessforce. The `record-run` skill only starts and completes a Run, and no longer calls `record_plan`, `record_action`, `record_definition_of_done_items` or `create_issue`. `harnessforce usage-limits` and `/harnessforce:usage-limits` are removed, and `/harnessforce:setup` no longer offers to share usage limits. `@harnessforce/semconv` drops the `hf.cycle.id` attribute. If you ran `harnessforce usage-limits on` earlier, restore the `statusLine` in your Claude Code user settings by hand.
