# harnessforce plugin for Claude Code and Codex

The `harnessforce` plugin (shown as "Harnessforce Observability") links your Claude Code and Codex
sessions to [Harnessforce](https://harnessforce.dev) Issues. It is distributed through the
`harnessforce-agent` marketplace in this repository. Claude Code installs it from the folder
[`distribution/harnessforce`](../../distribution/harnessforce), the plugin built against the production
connection URL and committed to this repository; Codex installs the same build from the npm package
`@harnessforce/claude-code-plugin`. Neither bundles the CLI (`/harnessforce:setup` installs
`@harnessforce/cli` from npm).

## What leaves your machine, where it goes, and how long it is kept

| What | Where | When |
| --- | --- | --- |
| Session registration: agent, session ID, repository, branch, commit, start time, the first prompt ID, and the send configuration | `POST <ingest>/v1/sessions` | `SessionStart` and the first prompt |
| Config snapshot: the kind, scope and name of each configured component, with a SHA-256 hash of its content | `POST <ingest>/v1/config-snapshots` | `SessionStart` |
| Work locations: repository and branch pairs, and the SHAs of the commits the session made | `POST <ingest>/v1/sessions/locations` | `Stop`, when they changed |
| Session wait: agent, session ID, the kind of wait (`permission` or `turn`), its start or end, the time, and for a permission the tool name | `POST <ingest>/v1/sessions/waits` | When the agent starts or stops waiting for you |
| Session turn: the tokens in the context and the size of the context window, the tokens before and after each compaction, and the kind and size of each attachment (numbers only, no contents, file names or paths) | `POST <ingest>/v1/sessions/turns` | `Stop` |
| Session usage summary: names and counts of the skills, commands, subagents and MCP servers used, permission requests, compactions and the turns a rate limit ended | `POST <ingest>/v1/session-usage` | `SessionEnd`, or a later `SessionStart`; in a cloud session also `Stop` |

`<ingest>` is `https://ingest.harnessforce.dev` unless you or your organization set another
destination. The hooks send only to it, with the ingest key described in
[The ingest key](#the-ingest-key). The hooks also run `harnessforce` (the CLI, when it is installed) on
your machine to decide whether a session is sent and to read the key, and run `git` to read the
repository, branch and commits.

The hooks never send prompts, responses, tool input or output, file contents, file paths, Bash
commands or environment values. Prompts, responses and tool content reach Harnessforce only through
Claude Code's own OpenTelemetry export, when `harnessforce login` or your organization turned it on; the
hooks do not send them. The [`diagram` skill](#diagram-skill) and the `harnessforce-mcp` plugin reach
other hosts, described in their sections.

The plugin declares every host it reaches in `network.hosts` of its `plugin.json`, so that
`claude plugin validate` and a marketplace review list them. The field is information only: it does not
allow or block a host. The hosts are `ingest.harnessforce.dev` (the hooks), `harnessforce.dev` (the CLI
and the `harnessforce-mcp` plugin), and the hosts the experimental [`diagram` skill](#diagram-skill)
uses when you ask for a diagram: `registry.npmjs.org` (also where a
[cloud session](#claude-code-cloud-sessions) installs the CLI from), `storage.googleapis.com` and
`googlechromelabs.github.io` (mermaid-cli and Chromium), `api.svgl.app`, `svgl.app`, `cdn.jsdelivr.net` and
`raw.githubusercontent.com` (logos), and `aws.amazon.com`, `*.awsstatic.com`, `services.google.com`,
`learn.microsoft.com` and `arch-center.azureedge.net` (the cloud providers' icon packages).

Harnessforce keeps session data for the retention period of the Workspace's plan (7 to 365 days), keeps prompt and response content for at most 30 days, and keeps
backups for at most 30 days after deletion. See the [privacy policy](https://harnessforce.dev/en/legal/privacy).

## Grok Build

Grok Build's terminal UI runs the hooks of the Claude Code plugins you installed, so a session there is
recorded as `grok_build` with no setup beyond the CLI and `harnessforce login`. What you chose for Claude
Code (the preset, the Projects and `--config-dir`) applies to it. Grok Build does not pass the `env` of `settings.json` to hooks,
so the hooks read the destination, `HARNESSFORCE_ENDPOINT`, from your user or managed settings themselves. Its sessions carry the registration,
the work locations and commits, and the names and counts of the tools used; no config snapshot, no
model, no tokens or cost, and no prompt, response or tool content. The hooks write nothing to the
session. It needs a CLI that accepts `--agent grok_build`; an older one sends nothing for Grok Build
until you update it. This has not been confirmed in a running Grok Build session: it follows the
published source of Grok Build.

The Grok Build Agents Window runs the hooks of the Grok Build manifest of this plugin
(`.cursor-plugin/plugin.json`), not those of the Claude Code plugin: add the
[`distribution/harnessforce`](../../distribution/harnessforce) folder as a Grok Build plugin. Its sessions are
recorded as `grok_build` under their `conversation_id`, with subagents in the Session of their parent, the work
locations and commits, and the names and counts of the tools used; no model, tokens or cost, and no config
snapshot, prompt, response, tool content or email address. The session context is added at the start of a
session, so the `record-session` skill can link it to an Issue. To read Harnessforce from the Agents Window, add
the MCP server `https://harnessforce.dev/mcp` in its MCP settings. This has not been confirmed in a running
Agents Window: it follows the published documentation of Grok Build.

## Antigravity

Antigravity (the App, the CLI and the IDE extensions) runs the hooks in `hooks.json` at the root of this plugin:
add the [`distribution/harnessforce`](../../distribution/harnessforce) folder as an Antigravity plugin, install the
CLI and run `harnessforce login`. What you chose for Claude Code (the preset, the Projects and `--config-dir`)
applies to it. Its sessions are recorded as `antigravity` under their `rootConversationId`, with subagents in the
Session of their parent, the work locations and commits, and the counts of subagents and MCP calls (MCP servers
by the names in `mcp_config.json`); no model, tokens or cost, and no config snapshot, prompt, response or tool
content. The last prompt that Antigravity gives every hook is never read. The session context is added at the
start of a session. It needs Antigravity CLI 1.5.22 or App 2.38.0 or later (older versions send nothing) and a
CLI that accepts `--agent antigravity`. To read Harnessforce from Antigravity, add the MCP server
`https://harnessforce.dev/mcp` as a `serverUrl` in `mcp_config.json`. This has not been confirmed in a running
Antigravity session: it follows the published documentation of Antigravity.

## What it contains

| Part | Purpose |
| --- | --- |
| `SessionStart` and `UserPromptSubmit` hooks | Register each session and its config snapshot with Harnessforce |
| `PreToolUse` hook (`Bash`) | Blocks a command that counts past work itself (`gh pr list` or `gh search prs` for 100 or more merged pull requests with dates, a bulk read of the session files) and names the Harnessforce MCP tools to use. Sends nothing. `HARNESSFORCE_SELF_COUNT_GUARD=off` in `env` of `settings.json` turns it off. `SessionStart` also says in one line when the MCP server is set up but needs authentication |
| `Notification` (a permission prompt), `PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit`, `Stop` and `SessionEnd` hooks | Send when the agent starts and stops waiting for you |
| `CwdChanged`, `Stop` and `PostToolUse` (`Write`, `Edit` and `Bash`) hooks | Record the repository and branch of the Git working trees a session works in, and send them at the end of a turn in which they changed |
| `PostToolUse`, `PostToolUseFailure`, `UserPromptExpansion`, `Notification`, `PostCompact`, `StopFailure` and `SessionEnd` hooks | Count the configured skills, commands, subagents and MCP servers a session uses and the turns a rate limit ended, and send the session usage summary |
| Skill `using-harnessforce` | Which skill to use for which request, how to pass the session ID, what each hook sends, what is not collected, and the excuses to stop at. The `SessionStart` hook injects its body into the context of every session (the build embeds the same text into the hook and the CLI), and a test keeps its hook table equal to the hooks the plugin and Codex wire |
| Skill `record-session` | Tells the agent when to start and complete a session |
| Command `/harnessforce:setup` | Checks Node.js, installs the `harnessforce` CLI, connects with `harnessforce login --connect-only`, asks once for a preset (metadata or team) and, when the Workspace has more than one Project, for the Projects to send, writes the settings with `harnessforce login --preset`, imports past sessions with the team preset, and confirms the first event after a restart |
| Command `/harnessforce:insights` | The agent also starts it when you ask in words to look back on your sessions, and not otherwise. Tells you that the agent reads parts of your transcripts through your model provider, runs `harnessforce insights --json`, shows the analysis and the before and after of earlier applied proposals, and makes proposals for the targets with enough data |
| Command `/harnessforce:status` | Runs `harnessforce status` (the Workspace, the setup steps that remain, whether this repository is assigned to a project, outdated agents) and `harnessforce top --once --json`, and summarizes the sessions on this machine. Read-only |
| Command `/harnessforce:import` | Runs `harnessforce import` and shows the imported count and why sessions were skipped |
| Command `/harnessforce:help` | Lists the CLI commands (`harnessforce --help`) and these commands, and says which ones are not wrapped (`login`, the interactive `top`, `run`) |
| Skill `propose-improvements` | How the agent writes a proposal (evidence, diff or pull request draft, expected effect, how to measure), keeps permissions minimal and loops bounded, and records it with `harnessforce insights record` before showing it |
| Skill `diagram` | Experimental. Draws architecture, CI/CD, state, error-flow, ER, Gantt and sequence diagrams of a repository, or of a system you describe, in Mermaid, renders them to SVG and PNG with product logos, and checks them against the sources. See [Diagram skill](#diagram-skill) |

Codex installs the same plugin from the same marketplace
(`codex plugin marketplace add lambda-script/harnessforce-agent`, then
`codex plugin add harnessforce@harnessforce-agent`). Codex reads the marketplace from
`.agents/plugins/marketplace.json`, a copy of `.claude-plugin/marketplace.json`. The plugin has
`.codex-plugin/plugin.json`, which Codex reads before `.claude-plugin/plugin.json`; like that manifest,
it has no version in this repository, and the build adds the package version. It gives Codex the
skills under `skills/` and the Codex-only skills under `codex/skills/`, and points it at an empty hook
file, an empty MCP server file and no commands, because Codex would otherwise load the Claude Code
hooks, an MCP server URL it cannot expand, and the commands. Codex gets its hooks and MCP server from
`harnessforce login` instead: hooks in a plugin lose their trust on every plugin update.

| Codex skill | Purpose |
| --- | --- |
| `$harnessforce:setup` | The steps of `/harnessforce:setup` for Codex: runs the CLI outside Codex's sandbox with your approval, and after the restart asks you to trust the hooks and, when the MCP server is on, run `codex mcp login harnessforce` |
| `$harnessforce:status`, `$harnessforce:import`, `$harnessforce:help` | The same as the commands of the same names. Codex's model does not pick them by itself (`agents/openai.yaml`) |
| `$harnessforce:propose-improvements` | The steps of `/harnessforce:insights`, for Codex sessions and Codex's configuration |

The `codex/skills/` directory is not in `.claude-plugin/plugin.json`, so Claude Code does not list these skills.

The hooks exist only in the build output, because their scripts come from the build. The source of the
plugin (`plugins/harnessforce`) has no hooks; the build output that Claude Code installs,
`distribution/harnessforce`, has them. `scripts/harnessforce-hook-main.cjs` there is built, without
minifying, from `src/` in `plugins/harnessforce` and `packages/agent-core`. See
[Building the local marketplace](../../docs/runbooks/local-marketplace.md).

The MCP server `harnessforce` (`<connection URL>/mcp`, HTTP), with the tools to start a session, read an
Issue and complete a session, is in the [`harnessforce-mcp` plugin](../harnessforce-mcp) of the same
marketplace, so that it can be turned off on its own. Turn it on or off with `harnessforce config set mcp on|off`.
It applies to Claude Code and Codex at once, without logging in again, and prints the steps that remain
([how to log in, and how to read another Project or several](../harnessforce-mcp/README.md)).
`harnessforce login` also enables and installs it when the device's `mcp` choice is on, and the first run of a new CLI and the `SessionStart` hook enable it on a
machine that had the `harnessforce` plugin on before the split.

## Install

Claude Code installs the plugin from `distribution/harnessforce` on the default branch, which holds the
latest published version and the fixes merged after it. Each release tags it
(`@harnessforce/claude-code-plugin@<version>`):

```text
/plugin marketplace add lambda-script/harnessforce-agent
/plugin install harnessforce@harnessforce-agent
/harnessforce:setup
```

In Codex:

```sh
codex plugin marketplace add lambda-script/harnessforce-agent
codex plugin add harnessforce@harnessforce-agent
```

Then type `$harnessforce:setup` in a Codex session.

To connect to a staging or local `apps/web` instead, install the
[local marketplace build](../../docs/runbooks/local-marketplace.md).

## Requirements

Claude Code 2.1.139 or later: the hooks start `node` with `args`, which older versions do not read.

Node.js 18 or later on `PATH`. Without it, Claude Code shows a non-blocking `hook error` and the session
continues without sending anything. On a Node.js with unfixed security issues (before 22.24.0, 24.24.0 or 26.15.1)
the hook still runs and shows one warning line at session start that names the version to update to.

## Warnings

When a hook cannot send, it shows one line in the session instead of staying silent: Node.js older than 18,
a failed restart of the hook process, sending not set up (`/harnessforce:setup`), an endpoint that is set
but not allowed, no ingest key in the keychain (for example after a reboot cleared the kernel keyring), a
destination that differs from the one `harnessforce login` saved, the Claude Code telemetry settings that
`harnessforce login` wrote missing from the user settings, a keychain that could not be read, and a session
registration that failed with anything other than 401. The line appears only at a session start that
registers (`startup`, `clear`, `fork`), except for the two startup failures, which appear at every session
start. Nothing is shown while sending works, and nothing is checked again later in the session. The hook also
warns when it cannot find the CLI, and when Claude Code cannot run the `otelHeadersHelper` that
`harnessforce login` wrote. Both happen after switching Node.js versions with nvm or mise once the old version
is removed; the line asks you to run `/harnessforce:setup` again.

## Updates

The hooks send `User-Agent: harnessforce-claude-code-plugin/<version>` and keep the update status the
server returns in `${CLAUDE_PLUGIN_DATA}/update-status.json`. When a session starts they show one line
for a newer version (once a day, and not while Claude Code updates the plugin automatically), for the
date a version stops sending after a security fix, or for an unsupported version. An unsupported version
sends nothing until you run `claude plugin update harnessforce@harnessforce-agent`; the session keeps
running. `harnessforce login` turns on automatic updates for the `harnessforce-agent` marketplace.

The plugin runs CLI commands, so it needs CLI 0.4.0 or later. At a session start that registers, the
hook runs `harnessforce --version` (up to 1 second) and, when the CLI is older, shows one line with
`npm install -g @harnessforce/cli@latest` at every start, even with `NO_UPDATE_NOTIFIER` or `CI` set.
Neither the hook nor `/harnessforce:setup` updates the CLI for you, and sending does not stop.

## The ingest key

The hooks send with the first of these keys that is set:

1. A Workspace ingest key that your organization distributes in managed settings (see below).
2. An ingest key you set in the plugin's settings (`ingest_key`).
3. The user ingest key that `harnessforce login` stored.

The key in the plugin's settings is for machines where you do not run `harnessforce login`, such as
containers. Cloud sessions do not use it (see [Claude Code cloud sessions](#claude-code-cloud-sessions)). Set it when you install the plugin, or later:

```sh
claude plugin install harnessforce@harnessforce-agent --config ingest_key=<key>
echo '{"ingest_key":"<key>"}' | claude plugin configure harnessforce@harnessforce-agent --values-stdin
```

Claude Code keeps it in the OS keychain (or `~/.claude/.credentials.json`), not in `settings.json`.
With it set, every session is sent to the key's Workspace without the checks `harnessforce login`
makes on this machine (whether the repository is linked and allowed); Harnessforce keeps only the
sessions of repositories assigned to a Project. It wins over `harnessforce login`, because setting it
is a choice to send every session to that Workspace; remove it to go back to `harnessforce login`.
It sends to `https://ingest.harnessforce.dev`, or to `ingest_endpoint` when you set one.
The hook ignores an `ingest_key` or `ingest_endpoint` whose value a repository's
`.claude/settings.json` or `.claude/settings.local.json` also writes in `env`, because Claude Code
passes such a variable to the hook when the option is not set.

## Claude Code cloud sessions

Cloud sessions (`claude --cloud`, claude.ai/code and routines) run in a new VM for every session, where
neither `harnessforce login` nor the CLI is present. The plugin's hooks record them by themselves, so you
set up two things once and do nothing per session (the hooks also install the CLI in the background, see
below):

1. Add the plugin to your claude.ai account. At [claude.ai/customize/plugins](https://claude.ai/customize/plugins),
   add the marketplace `lambda-script/harnessforce-agent` and install `harnessforce`. On Team and Enterprise
   plans, an Owner may have to allow this, or can sync the marketplace for the whole organization.
2. In the settings of the cloud environment the sessions use, add a network secret for the host
   `ingest.harnessforce.dev` whose value is a Harnessforce ingest key, sent as an `Authorization` Bearer.
   To record in another Harnessforce environment, such as staging, also set the environment variable
   `HARNESSFORCE_URL` to its URL (`https://stg.harnessforce.dev`) and put the network secret on that
   environment's ingest host (`stg-ingest.harnessforce.dev`) with a key that environment issued.
   Use a user ingest key for your own environment, and a Workspace ingest key for an environment you share,
   because a shared environment adds the secret to everyone's sessions.

The hooks see a cloud session by `CLAUDE_CODE_REMOTE=true`, which the cloud VM sets and a machine never does.
In a cloud session they:

- read no key: not the keychain, the managed settings, nor the plugin's settings. They send without
  `Authorization`, and Anthropic's agent proxy adds the network secret outside the VM, so commands in the
  session cannot read the key.
- send only to a Harnessforce ingest, ignoring `HARNESSFORCE_ENDPOINT` and `ingest_endpoint`, so a
  repository's settings cannot send the session to a host outside Harnessforce. That ingest is the one of the
  environment `HARNESSFORCE_URL` names (`https://stg.harnessforce.dev` sends to
  `https://stg-ingest.harnessforce.dev`), and without `HARNESSFORCE_URL` the one of the build
  (`https://ingest.harnessforce.dev`). When `HARNESSFORCE_URL` is not a Harnessforce address, they send
  nothing and the session start shows one line saying so.
- keep the environment's proxy and CA variables and start Node.js with `NODE_USE_ENV_PROXY=1`, because the
  VM reaches the internet only through that proxy and Node.js `fetch` does not follow `HTTPS_PROXY` by itself.
- send the session registration (resent with the first prompt), the work locations and the
  [session turn](#session-turn), and at the end of
  each turn read the session's conversation record and send its tokens and models since the start of the
  session, the same items `harnessforce import` sends. Harnessforce lists a session from these, not from the
  registration, and takes the latest.
- read the configuration of the key from `GET /v1/key-configuration` at the session start, and send what it
  allows. With `team` they also send the config snapshot, which includes the plugins the cloud session
  takes from your claude.ai account, and, at the end of each turn, the session usage summary. With
  `metadata`, or when the configuration cannot be read, they send neither. When the session start cannot
  read it, the first prompt reads it again. Harnessforce answers `metadata` for every key that was not
  issued as a cloud key, a Workspace ingest key included. They never send content, and do not build
  repository rules, because the VM does not last until another session could send them.
- when the CLI is missing, start installing `@harnessforce/cli` from `registry.npmjs.org` in the background
  and do not wait for it: the records above do not need the CLI. If it cannot be installed (for example
  with the network level `None`), the next prompt or the end of the turn shows one line saying so. Install
  that package globally in the environment's setup script instead; an environment with the CLI installs
  nothing.
- never stop the session. Without the network secret the ingest answers 401, and the first hook that gets it
  shows one line saying the environment has no network secret; nothing more is sent in that session. When
  the environment has no network secret for the host at all, the agent proxy refuses the request before it
  reaches the ingest, and the session start shows one line that points at the network secret. Right after
  the VM starts, the registration can miss the 2-second limit even with the network secret; the session
  start then says so in one line, and the first prompt sends the registration again. A cloud
  session does not show the session start's warning on screen, so the hooks also put that line in the
  session's context, after the `harnessforce agent_session_id:` line, for Claude to tell you.

Sessions on your machine (no `CLAUDE_CODE_REMOTE=true`) send as before.

## Session registration hooks

The `harnessforce` plugin registers each Claude Code session with Harnessforce so that runs can be
linked to issues. On `SessionStart` (`startup`, `clear`, `fork`) it sends the session ID and the git
repository, branch and commit of `cwd` to `POST <HARNESSFORCE_ENDPOINT>/v1/sessions`. On the first
prompt it sends the same registration again with the prompt ID. The hook never sends prompts,
responses or file contents. Prompts and responses are sent only through the OTel settings that
`harnessforce login` or managed settings write. `harnessforce config set send-content off` stops them unless
managed settings set them. Codex's own settings cannot stop it from emitting tool arguments and output, so the
local forwarder removes them before sending after `off`.

- For an organization, set `HARNESSFORCE_ENDPOINT` (the ingest base URL, `https:`) and
  `HARNESSFORCE_INGEST_KEY` (a Workspace ingest key) in
  the `env` of the managed settings file (`managed-settings.json` or `managed-settings.d/*.json` in
  the managed directory). The hook reads the Workspace key and its endpoint only from those files,
  never from the process environment, because a repository's `.claude/settings.json` can set
  environment variables. Values distributed through MDM or server-managed settings are not read.
  Hooks do not receive `OTEL_*` variables, so these are separate.
- Without a managed Workspace key, the hook sends to `HARNESSFORCE_ENDPOINT` from the environment with
  the user ingest key that `harnessforce login` stored for
  `HARNESSFORCE_WORKSPACE_ID`, reading it by running `harnessforce otel-headers` (1 second limit). It runs the
  `harnessforce` on `PATH`, or, when there is none, the CLI that `cli.json` in the CLI's fixed location
  (`~/.local/share/harnessforce/bin`, or `%LOCALAPPDATA%\harnessforce\bin` on Windows) points at, with the
  hook's own Node.js. The CLI keeps that file current, so the hooks keep working after you switch Node.js
  versions.
  With a user key and `HARNESSFORCE_ISSUE` (set by `harnessforce run`), the registration claims `source=cli`
  with that issue identifier. A Workspace key never claims `source=cli`.
- Requires Node.js 18 or later on `PATH`. The hook always exits 0: outside a git repository, without
  configuration, on errors, or after 2 seconds it gives up quietly and writes the reason to stderr
  (Claude Code's debug log). Without Node.js, Claude Code shows a non-blocking `hook error`.
- If the key is revoked, Claude Code shows once per session:
  "The Workspace's ingest key has been revoked. Contact a Workspace administrator" (Workspace key) or
  "Your ingest key has been revoked. Run `harnessforce login`" (user key)

## Work location hooks

A session often starts in the repository's main checkout and then works in a worktree or on a new
branch. To link such runs to their pull requests, the plugin records the repository and branch of
each Git working tree the session works in, at the time it observes it: the new working directory on
`CwdChanged`, the directory of the file on `PostToolUse` of `Write` and `Edit`, the absolute path a
`Bash` command first moves to on its `PostToolUse` (`cd <absolute path> &&` or `git -C <absolute path> ` at its
start; only commands that succeeded, and not on Windows), and `cwd` on `Stop`.
At the end of each turn (`Stop`), when these pairs differ from the pairs sent last, it sends them to
`POST <HARNESSFORCE_ENDPOINT>/v1/sessions/locations`.

- It sends only the agent, the session ID, up to 10 pairs of repository and branch, and the SHAs of
  the commits the session made in them. Paths, commit messages, file names, the content of edits and
  the rest of `Bash` commands are never sent. The record lives in
  `scratchpad_dir` (`locations-<session_id>.json`); without `scratchpad_dir` nothing is recorded.
- The hooks run asynchronously and never delay a turn. A failure writes
  `harnessforce: session location failed (<reason>)` to stderr and is retried at the next turn; after a
  `401` the session stops sending. `CwdChanged` writes nothing to stderr.

## Session waits

The plugin tells Harnessforce when the agent waits for you: a permission wait from a permission prompt until the
next tool result (`PostToolUse` or `PostToolUseFailure`), prompt, `Stop` or `SessionEnd`, and a turn wait from
`Stop` until your next prompt or `SessionEnd`. The hooks run asynchronously, except at `SessionEnd`, where the
send fits in the same one second as the usage summary. A wait that cannot be sent is not sent again. The open
waits are marked in `CLAUDE_PLUGIN_DATA` (`usage/<session_id>.wait-<kind>`); without it nothing is sent. With
your own ingest key, `SessionEnd` also runs `harnessforce` to read the key when a wait is open.

Claude Code tells the plugin about a permission prompt with a `Notification` hook, which fires when the prompt has
had no answer for about 6 seconds. A prompt you answer sooner is neither sent as a wait nor counted. The
notification does not name the tool, so the hook reads the tool name and the time it was called from the last
megabyte of the session's transcript on your machine, and reads nothing else from it into the wait. While an
`Agent` or `Skill` call is open, the wait starts at the time of the notification and has no tool name. A subagent
running in the background is not seen: if it asks while a call of the session itself is open, the wait takes that
call's name and time. Of several open calls, the wait takes the first one.

## Session turn

At the end of each turn (`Stop`), the hook reads the session's record on your machine (the Claude Code
transcript; for Codex the rollout, read by `harnessforce hook stop`) and sends one element to
`POST <HARNESSFORCE_ENDPOINT>/v1/sessions/turns`: the agent, the session ID, the turn's ID, the time it
ended, the tokens in the context after the last response and the window's size, the tokens before and after
each compaction (with `auto` or `manual` for Claude Code), and the kind (`image`, `file`, `pasted_text`) and
size of each attachment of the prompt. It never sends their contents, names or paths. These are numbers, so
they are sent whether or not this machine sends content, the config snapshot or the usage summary. A session
that is not allowed sends nothing.

- The window's size comes from the hook's input, which Claude Code gives from 2.1.345. With an earlier
  version the context is left out.
- For Codex, only images count as attachments: its rollout does not mark pasted text or mentioned files.
- The element also carries the percentage used of each usage-limit window of your plan and when it resets.
  `harnessforce login --usage-limits off` leaves them out. For Claude Code, the CLI's `harnessforce status-line`
  keeps these numbers on the machine, so a session without the CLI's login sends none.
- A turn that could not be sent is kept (in `scratchpad_dir` for Claude Code, next to the Codex work
  location record for Codex) and sent with the next one; after a `401` the session stops sending. A
  Claude Code session without a `scratchpad_dir` sends each turn once and keeps nothing.
- `Stop` is an async hook, so a one-shot run (`claude -p`, `codex exec`) can end before the turn is
  sent.

## Config snapshot

At the same `SessionStart`, the hook also sends a config snapshot to
`POST <HARNESSFORCE_ENDPOINT>/v1/config-snapshots`, including outside a git repository. The snapshot
describes the agent configuration as a list of components. Each component has a kind, a scope and
an identifier, plus a SHA-256 hash:

- CLAUDE.md files and rules, skills, agents, commands and workflows, from the managed directory,
  `~/.claude` and the repository root.
- `hooks`, `permissions` and `model` from each settings file.
- MCP servers from `.mcp.json`, `~/.claude.json` and `managed-mcp.json`.
- The same kinds of component from enabled marketplace plugins in the plugin cache.

File contents, settings values and MCP server configuration (URLs, headers, environment) are never
sent, only their hashes. The hashes of hooks and MCP servers leave out the values that can carry
credentials: `env` and `headers` values, `args`, and the userinfo, query and fragment of URLs, so a
hash cannot be brute-forced back to a short secret. Nothing is sent when there are no components, and the snapshot is skipped
when collection takes over 1 second or finds more than 1,000 components. The collector lives in
`packages/agent-core/src/config`, shared with `harnessforce run` so it can compute the same snapshot ID.

## Session usage summary

The hooks count, per session, the calls and failures of skills (started through the Skill tool),
commands (typed by you), subagents (started through the Agent tool) and MCP servers, plus permission
requests, compactions and the turns a rate limit ended (`StopFailure` with `rate_limit`; only the count,
never the error text; `claude -p` and the Agent SDK can exit without waiting for that hook, so
sessions without a screen send no number), and send one summary per session to
`POST <HARNESSFORCE_ENDPOINT>/v1/session-usage`. Claude Code's telemetry hides the names of your own
skills, commands, subagents and MCP servers, and the setting that reveals them also sends Bash
commands and file paths, so the hooks count the names themselves.

- Only names that are identifiers in the session's config snapshot are sent; other calls, such as
  built-in subagents, are added to an `other` count. Each list keeps the 200 most called names. Prompts,
  command arguments, tool inputs and results, error messages, compaction summaries and file paths are
  never read into the record or sent. The MCP tool name is reduced to its server.
- The record lives in `${CLAUDE_PLUGIN_DATA}/usage/`: `<session_id>.jsonl` holds one line per counted
  call (time, prompt ID, kind, identifier, failure) and `<session_id>.json` holds the Workspace, the
  session's identifiers and how much of the record was sent. `SessionStart` creates them when it has a
  destination and a key, and removes files unchanged for 30 days, up to 100 at a time.
- With a Workspace key from managed settings, `SessionEnd` sends the summary within 1 second of its
  start, without running `harnessforce otel-headers`, because Claude Code gives all `SessionEnd` hooks 1.5 seconds
  together. With a user key, or when that send fails, the next `SessionStart` sends up to 20 summaries of
  other sessions of the same Workspace whose record has not changed for 10 minutes, oldest first.
- In `claude -p` and the Agent SDK, when `harnessforce login` set up the telemetry, the `SessionEnd` hook stays
  until 4.8 seconds after its start (1.2 seconds on a machine that logged in with an older CLI: run
  `harnessforce login` again). Claude Code stops waiting for its telemetry at exit after about 2 seconds
  (a larger `CLAUDE_CODE_OTEL_SHUTDOWN_TIMEOUT_MS` did not extend this on 2.1.300 to 2.1.355), but keeps sending
  while `SessionEnd` hooks run, so short runs keep their tokens and cost unless sending takes longer than that.
  Claude Code cuts `SessionEnd` hooks at 1.5 seconds unless `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` raises it, so
  `harnessforce login` writes `6000`, and the hook waits at most that value minus 300 ms. It does not wait in an
  interactive session, or after `/clear` or `/resume`.
- The counting hooks run asynchronously and never delay the agent. Failures are written to stderr as
  `harnessforce: session usage failed (<reason>)`; a `401` at `SessionStart` shows the revoked-key
  notice like the registration does.

## Diagram skill

The `diagram` skill is experimental and renders on macOS and Linux. It sends nothing to Harnessforce. To render, it runs mermaid-cli
12.2.0 with `npx` (or the `mmdc` that `MMDC` names), which downloads mermaid-cli from npm and Chromium on
first use (about 1.4 GB in the npm and Puppeteer caches), so rendering fails without network access. It fetches each logo it draws from a public
source (svgl, devicon, the `gilbarbara/logos` collection, Lucide, and the icon packages of AWS, Google
Cloud and Azure), or from the URL the diagram names, into
`${XDG_CACHE_HOME:-~/.cache}/harnessforce-diagram/icons`, so those sites see the names of the products
in a diagram. Logos named as files in the repository (`name=<path>`) are not fetched.

## License

[Apache-2.0](../../LICENSE)
