# @harnessforce/semconv

The semantic conventions of [Harnessforce](https://harnessforce.dev): the
`hf.*` OpenTelemetry resource attribute names and the JSON Schemas of the items sent to the
Harnessforce ingest API. The `harnessforce` CLI and the Claude Code plugin hook build what they send from this
package, and the Harnessforce service validates what it receives against the same schemas.

## Install

```sh
npm install @harnessforce/semconv
```

It is an ES module with no side effects and one runtime dependency,
[`@sinclair/typebox`](https://github.com/sinclairzx81/typebox). Node.js 18 or later.

## Usage

### Attributes

```ts
import { ATTR, EXECUTION_MODES } from "@harnessforce/semconv";

const attributes = {
  [ATTR.issueIdentifier]: "ENG-42", // "hf.issue.identifier"
  [ATTR.vcsRepository]: "github.com/acme/web", // "hf.vcs.repository"
  [ATTR.executionMode]: EXECUTION_MODES[1], // "ai"
};
```

`ATTR` maps each attribute to its name (`hf.workspace.id`, `hf.issue.identifier`,
`hf.agent.config_version`, `hf.vcs.branch`, ...). `EXECUTION_MODES` and `EXECUTION_ACTOR_TYPES` list
the allowed values of `hf.execution.mode` and `hf.execution.actor_type`.

### Schemas

Each schema is a plain JSON Schema object (built with TypeBox) with a static TypeScript type:

| Key in `SCHEMAS` | Schema | Type |
| --- | --- | --- |
| `session-registration` | `SessionRegistrationSchema` | `SessionRegistration` |
| `session-import` | `SessionImportSchema` | `SessionImport` |
| `config-snapshot` | `ConfigSnapshotSchema` | `ConfigSnapshot` |
| `analysis-report` | `AnalysisReportSchema` | `AnalysisReport` |
| `session-usage-summary` | `SessionUsageSummarySchema` | `SessionUsageSummary` |
| `session-wait` | `SessionWaitSchema` | `SessionWait` |
| `session-turn` | `SessionTurnSchema` | `SessionTurn` |
| `ingest-event` | `IngestEventSchema` | `IngestEvent` |
| `host-attribute` | `HostAttributeSchema` | `HostAttribute` |
| `host-metric` | `HostMetricSchema` | `HostMetric` |

Every schema's `agent` is one of `AGENTS`: `claude_code`, `codex`, `antigravity`, `opencode` and `grok_build`.
A session import's `source` is one of `IMPORT_SOURCES`: `import` for a session read on the machine, and `cloud` for
a session imported from a cloud agent.

A config snapshot may carry `repository_rules` (`RepositoryRulesSchema`, type `RepositoryRules`): the rules that
`harnessforce rules build` made for the session's repository. They hold globs, regular expressions, counts and
identifiers only, never a file name, a rule's text or code. JSON Schema cannot count bytes, so check that the
serialized rules are at most `REPOSITORY_RULES_MAX_BYTES` (64 KiB) yourself.

A session usage summary of `collector_version` 0.2.0 or later may carry the catch-layer counts: `pre_push_checks`,
`agent_pushes`, `rule_detectors`, `local_stops`, `secrets`, `local_coverage` and `limit_hits`. Each is optional, and
a summary without one has not measured it, which is not the same as 0.

A session registration may carry `model`, the model the session works with, as a token of 1 to 128 characters.
It is for an agent that sends no OpenTelemetry signals, so its token counts and cost stay unmeasured. In a session
import `model` is required.

A session registration and a session import may carry `send_configuration` (`SendConfigurationSchema`, type
`SendConfiguration`): what the machine sends for that session. Its optional `host_metrics` is one of
`HOST_METRICS_STATES` (`on`, `off`, `windows`, `container`); `windows` and `container` say the machine does not
measure the host there.

A host attribute (`/v1/hosts`) describes the machine, with `kind` one of `HOST_KINDS` (`workstation`, `vps`,
`cloud_vm`). A host metric (`/v1/hosts/metrics`) is one minute of CPU, memory, disk and network values; its `minute`
has zero seconds. Ratios are numbers from 0 to 1. A metric's session may carry `disk_index`, the position in `disks`
of the mount point that holds its working tree; check that it is below the length of `disks` yourself, because JSON
Schema cannot.

Compile them with the JSON Schema validator of your choice. The schemas use the `date-time`, `date`
and `uri` formats, so enable format validation. On runtimes that forbid code generation, such as
Cloudflare Workers, pick a validator that does not generate code.

```ts
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { SCHEMAS, type SessionRegistration } from "@harnessforce/semconv";

const ajv = new Ajv({ strict: true });
addFormats(ajv);
const validate = ajv.compile<SessionRegistration>(SCHEMAS["session-registration"]);
```

Every schema's `$id` is `urn:harnessforce:semconv:<major>:<name>` (`schemaId(name)`, with
`SEMCONV_MAJOR`), so a consumer can tell which major a schema belongs to.

### Tokens and instants

A token is a string of 1 to 256 (or the stated maximum) Unicode code points with no character of the
Unicode `White_Space` property. `isToken(value, maxLength)` checks the same rule as the schemas.

The token schemas keep the length limit in their `pattern` and not in `maxLength`, because some
validators count `maxLength` in UTF-16 code units and would reject a 256 code point token of astral
characters. The pattern counts code points whether or not the validator compiles it with the `u` flag.

An instant is an ISO 8601 date-time with `Z` or a `±hh:mm` offset (`hh` 00 to 23, `mm` 00 to 59) from
1677-09-21T00:12:44Z to 2262-04-11T23:47:16Z. The schemas check the shape, the offset and the year;
JSON Schema cannot compare the instant after its offset, so use `isInstant(value)` for the exact range.

### Repository names

`normalizeRepository(remoteUrl)` turns a git remote URL (HTTPS, SSH or scp-like) into the
lowercase `<host>/<owner>/<name>` form used by `hf.vcs.repository` (for example
`git@github.com:Acme/Web.git` becomes `github.com/acme/web`), and returns `undefined` for remotes that do
not have that shape, such as local paths, `file://` URLs and GitLab subgroups.

### Secret patterns

```ts
import { REDACTION_RULES, redactText } from "@harnessforce/semconv";

redactText("DATABASE_URL=postgres://app:pa55word@db.internal/main");
// { text: "DATABASE_URL=[REDACTED:connection_string]", count: 1 }
```

`REDACTION_RULES` lists, in the order they are applied, the regular expressions that the Harnessforce
service uses to redact telemetry: `private_key`, `connection_string`, `jwt`, `api_key` (Anthropic,
OpenAI and Google API keys, GitHub tokens, AWS access key IDs, and Harnessforce ingest keys, access
tokens and refresh tokens), `bearer_token`, `email` and `phone` (E.164 and Japanese domestic numbers).
`redactText` replaces each match with `[REDACTED:<kind>]` and counts the replacements. Pass
`{ skipPhone: true }` for names, where digits are not phone numbers. The patterns are global
regular expressions; copy one before calling `test` or `exec` on it.

## Versioning

This package follows semantic versioning from 0.1.0: adding attributes or vocabulary is a minor
release, and changing their meaning or removing them is a major release.

## License

[Apache-2.0](https://github.com/lambda-script/harnessforce-agent/blob/main/LICENSE)
