# @harnessforce/cli

`harnessforce`, the command line of [Harnessforce](https://harnessforce.dev). It
connects a machine to a Harnessforce Workspace, supplies the ingest key to Claude Code's OpenTelemetry
exporter, launches an agent linked to an Issue, and imports the metadata of past Claude Code and Codex sessions.

It is used together with the `harnessforce` Claude Code plugin, whose `/harnessforce:setup` installs
it. It is published on npm. To connect to a staging or local Harnessforce instead, install it from the
[local marketplace build](https://github.com/lambda-script/harnessforce-agent/blob/main/docs/runbooks/local-marketplace.md).

## Requirements

- Node.js 22.24.0 or later 22.x, 24.24.0 or later 24.x, or 26.15.1 or later (the same Node.js the plugin hook uses). Earlier
  versions have unfixed security issues, including a memory corruption in `JSON.parse` (CVE-2026-143945, 26.x before
  26.15.1). The CLI and the hooks still run on Node.js 18 and later, but `harnessforce status` and the SessionStart
  warning name the version to update to.
- An OS keychain: macOS Keychain, the Windows Credential Manager, or on Linux the Secret Service or the
  kernel keyring (keyutils). Keys and tokens are never written to a plain file.
- Codex 0.170.0 or later to send Codex telemetry: earlier versions ignore `[otel].headers_helper` and send
  without the key, so Harnessforce rejects it.

## Install

```sh
npm install -g @harnessforce/cli
harnessforce login
```

## Commands

`harnessforce --help` (or `harnessforce` alone) lists the commands, with the ones your agents run (`otel-headers`, `hook`, `insights record`) apart from the ones you run. `harnessforce <command> --help` explains when to use a command, what it sends and does not send, its exit codes, and examples. A bad argument prints what is wrong and the command's usage, and exits 2 (`otel-headers` and `hook` exit 1, because Claude Code and the hooks read those exit codes). An unknown command suggests the closest one.

| Command | What it does |
| --- | --- |
| `harnessforce login [--port <port>] [--plugin-version <version>] [--no-plugin-auto-update]` | Logs in with the browser, stores a user ingest key and an API token in the keychain, and configures Claude Code and Codex. Ends with the next command to run |
| `harnessforce logout` | Revokes this machine's user ingest key and login in each Workspace, then removes them from the keychain and removes the settings `harnessforce login` wrote. Keeps the send-content and usage-limit choices and managed settings |
| `harnessforce config get plugin-auto-update` / `harnessforce config set plugin-auto-update on\|off` | Prints / applies at once whether Claude Code and Codex update the Harnessforce plugin. `off` pins it to the release of the installed version; `on` removes the pin |
| `harnessforce config get send-content` / `harnessforce config set send-content on\|off` | Prints / saves whether this machine sends prompts, responses and tool input and output. `get` prints one line, `on` or `off`, and `off` on a machine that sends nothing because no preset is chosen. The choice stays when you log in again; `off` takes effect without the network |
| `harnessforce config get mcp` / `harnessforce config set mcp on\|off` | Prints / applies at once whether Claude Code and Codex have the Harnessforce MCP server. Needs no new login and does not change the ingest key. See [The MCP server](#the-mcp-server) |
| `harnessforce otel-headers [--agent codex]` | Prints the `Authorization` header for Claude Code's `otelHeadersHelper`, or with `--agent codex` for Codex's `[otel].headers_helper`. Exits 3 when there is no key, 4 when the destination differs from the pinned origin, 5 while the CLI version is unsupported, and 1 on other failures. On Linux, after printing a key read from the kernel keyring, it moves that Workspace's items to an unlocked Secret Service (not when the hook starts it), so a reboot does not lose them |
| `harnessforce run --issue <identifier> -- <agent> [args]` | Launches an agent with its session linked to an Issue |
| `harnessforce import` | Sends the metadata of past Claude Code and Codex sessions in repositories assigned to a project |
| `harnessforce collect setup codex` / `harnessforce collect [--watch]` | Records a Codex cloud task from inside its VM. Does nothing on any other machine. See [Codex cloud tasks](#codex-cloud-tasks-harnessforce-collect). Always exits 0, except 2 for bad arguments |
| `harnessforce status [--json]` | Says in one line (`Sent from here`) what this machine sends from the repository of the current directory, where, and why: the preset it chose, an excluded repository, managed settings. Then shows the connected Workspace, your role, the setup steps that remain with their URLs, whether the `origin` repository of the current directory is assigned to a project, whether the MCP server is on in each agent and how to check its login and Project, each of `claude` and `codex` that is older than the oldest version Harnessforce supports, each Harnessforce hook that Codex does not run because you have not trusted it or it changed since you did (`codex_hooks`; it asks `codex app-server`, and only on a machine whose Codex `config.toml` has the hooks), and which CLI and version the plugin hooks run (`hook_cli`) and whether Claude Code can run `otelHeadersHelper` (`otel_headers_helper`). Reads only from Harnessforce; on this machine it only rewrites an `otelHeadersHelper` of `harnessforce otel-headers` to the launcher. The remote URL and the agent versions stay on this machine. Exits 0 whenever the status was read. On a machine that is not logged in, or where it cannot read the keychain, it prints that one line, says why the rest is missing on stderr, and exits 0; `--json` exits 1 there |
| `harnessforce insights [--all] [--no-send] [--show-report] [--json]` | Analyzes past sessions on this machine by public rules and sends the counts (analysis reports) |
| `harnessforce insights --quiet [--all]` | Analyzes and sends like `harnessforce insights`, but writes nothing to stdout. Meant for your OS scheduler |
| `harnessforce insights schedule` | Prints one cron line that runs `harnessforce insights --quiet` every Monday at 9:00 local time. Changes nothing and makes no network request |
| `harnessforce insights record` / `harnessforce insights clear` | Records a proposal from stdin / deletes everything under `~/.harnessforce/insights/` |
| `harnessforce top [--once] [--json] [--ascii] [--theme <auto\|light\|dark\|ansi>]` | Shows the Claude Code and Codex sessions on this machine in the terminal: state, tokens, context and tool failures. Reads only local files and never connects to Harnessforce |
| `harnessforce hook session-start` | The entry of Codex's `SessionStart` hook: reads `session_id`, `cwd` and `source` from stdin, registers the session, and prints the session ID for the agent's context. Always exits 0 |
| `harnessforce hook user-prompt-submit` | The entry of Codex's `UserPromptSubmit` hook: on the first prompt of a session, resends the registration when the `SessionStart` hook could not send it, or registers the session from `cwd` when that hook saved nothing. Always exits 0 |
| `harnessforce hook subagent-start` | The entry of Codex's `SubagentStart` hook: registers the subagent's thread (`agent_id`) as its own session with the repository, branch and commit of `cwd`, so the subagent's telemetry is kept and linked like the parent's. Prints nothing. Always exits 0 |
| `harnessforce hook pre-tool-use` | The entry of Codex's `PreToolUse` hook for `Bash`: blocks a command that counts past work itself and names the MCP tools to use instead (see [Counting past work yourself](#counting-past-work-yourself-is-blocked)). Sends nothing. Always exits 0 |
| `harnessforce hook post-tool-use` / `stop` | The entries of Codex's `PostToolUse` (`apply_patch` and `Bash`) and `Stop` hooks: record the repository and branch of the working trees the session works in, and send them at the end of a turn in which they changed. Always exit 0 |
| `harnessforce --version` | Prints the version |

## Watching your sessions (`harnessforce top`)

`harnessforce top` reads the Claude Code transcripts on this machine (the same place as `harnessforce import`) and the
Codex rollouts (`sessions/YYYY/MM/DD/rollout-*.jsonl` under `$CODEX_HOME` when it is an absolute path, otherwise
`~/.codex`) and shows one row per session whose last event is within 24 hours. It needs no `harnessforce login`, makes no network
connection, never reads the keychain and writes nothing to disk. It shows counts, times, ids, the repository and
branch, model and tool names only: no prompt, response, tool input or output, path, command or error text, no cost and
no context percentage.

- The `agent` column says `claude` or `codex`; `--json` uses `claude_code` or `codex`. For Codex, the tool failure
  count is blank (`tool_failures` is `null`) because Codex does not save whether a call succeeded; the tool column
  shows the call count only. Rollouts compressed to `.jsonl.zst` and `archived_sessions` are not read
  (Codex compresses only rollouts older than 7 days).
- A session is `active` when its last event is within 60 seconds, otherwise `idle`.
- Keys: `q` quit, `?` help, `↑` `↓` / `j` `k` select, `Enter` detail, `Esc` back, `/` filter, `s` order, `p` pause, `r` refresh.
- `--once` prints one plain-text table (no escapes). `--json` prints `{"sessions": [...]}`. A pipe or redirect behaves like `--once`.
- `--ascii` draws with ASCII characters only.
- The terminal background is never painted. Colors are foreground only, so a symbol and its label always carry the
  meaning. `--theme auto` asks the terminal for its background once (100 ms limit); when it answers, the colors of the
  Harnessforce web design system are used, and any color with less than 3:1 contrast on that background is left out.
  Without an answer, or with `--theme ansi`, the terminal's own 16 colors are used. `NO_COLOR` turns colors off.
- The screen restores the alternate screen and the cursor on `q`, Ctrl-C, SIGTERM, SIGHUP and a normal exit. A console that does not understand VT escape sequences is not detected: use `--once` or `--ascii` there.
- `~/.harnessforce/config.json` may set `{"top": {"ambiguous_width": 2, "braille": true}}`. An unreadable file or a
  value out of range falls back to the defaults and says so; the file is never written.

## Counting past work yourself is blocked

Harnessforce holds the sessions, costs, failures and merges of your team. When an agent counts them itself, the numbers
differ from what Harnessforce shows and the agent never learns which values Harnessforce lacks. A `PreToolUse` hook for
`Bash` (the Claude Code plugin's `pre-tool-use`, and `harnessforce hook pre-tool-use` in Codex) blocks these commands and tells
the agent to use the MCP tools `aggregate_sessions`, `list_sessions`, `search_logs`, `list_evaluations`,
`search_artifacts`, `get_metric_catalog` and `get_metric_series`, to ask you to connect the MCP server when the tools are
missing, and to report a value Harnessforce does not return instead of counting it:

- `gh pr list` or `gh search prs` that takes 100 or more pull requests including merged ones (`--state merged` or `all`,
  `--merged`, or a search for `is:merged`; `gh search prs` without `--state open`) with `mergedAt`, `createdAt` or `closedAt`
  in `--json`. Without `--limit`, `gh` takes 30.
- A command that reads the session files under `~/.claude/projects` or `~/.codex/sessions` in bulk (a glob, `find`, `rg`,
  `xargs`, `grep -r`, Python's `glob`) and counts them (`wc`, `sort`, `jq`, `awk`, Python and the like).

A command that takes fewer than 100 pull requests, leaves out the date fields, lists open pull requests, runs `gh pr view` or
reads one session file is not blocked. The hook reads the command text only: it does not read inside a script or `bash -c`,
`gh api`, or the same data taken in several smaller calls. It sends nothing.

To turn it off, set `HARNESSFORCE_SELF_COUNT_GUARD=off` in the environment of the agent: in Claude Code under `env` in
`settings.json`, in Codex in the shell that starts it. Any other value, or none, keeps the guard on.

At the start of a session, when the Harnessforce MCP server is set up but cannot be used (Claude Code: `claude mcp get` says
it needs authentication or fails to connect; Codex: `codex mcp list --json` says it is not logged in), the context says so in one
line and tells the agent to ask you to connect it (`/mcp` in Claude Code, `codex mcp login harnessforce` in Codex). Nothing is
added when the server is connected, is not set up, or its state cannot be read.

## Codex work location hooks (`harnessforce hook post-tool-use` and `stop`)

Codex has no event for a change of the working directory, so these hooks record the repository and branch
of the working tree of each file named in an `apply_patch` patch (`*** Add File:`, `*** Update File:`,
`*** Delete File:` and `*** Move to:` lines; relative paths are resolved from `cwd`), of the absolute path a
`Bash` command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start, whatever its
exit code; not on Windows), and of `cwd` at the end of each turn. At `Stop`, when the pairs differ from the pairs sent last, they are sent to
`/v1/sessions/locations` with the same destination and key as the `SessionStart` hook. Only the agent, the
session ID and up to 10 pairs of repository and branch are sent; paths, commits, file names and the content
of patches and the rest of `Bash` commands are not. Codex gives hooks no scratchpad, so the record is kept in
`<temporary directory>/harnessforce-locations/codex-<session_id>.json`; on macOS and Linux the directory
must be owned by you with mode `0700`, or nothing is recorded. `stop` always prints `{}`, and both always
exit 0. A machine set up with an earlier `harnessforce login` gets these hooks when you run it again and
trust them in `/hooks`. A machine whose `PostToolUse` matcher is `^apply_patch$` records no `Bash` command
until `harnessforce login` replaces the matcher and you trust the hook again in `/hooks`; until then Codex runs
neither `apply_patch` nor `Bash` through it.

`stop` also reads the turn from the Codex rollout (`transcript_path` and `turn_id` of its input) and sends
its numbers to `/v1/sessions/turns`: the tokens in the context and the window's size, the tokens before and
after each compaction, and the size of each image attached to the prompt. It sends no prompt, response,
file name or path, so it sends them also after `harnessforce config set send-content off`. A turn that could
not be sent is kept in `codex-<session_id>.turns.json` in the same directory and sent with the next one;
after a `401` the session stops sending.

Each turn also carries how much of your usage limits you have used (for Codex, the percentage of each window of
`rate_limits` in the rollout, and when it resets; Claude Code turns get the same from
[`harnessforce status-line`](#claude-code-status-line-harnessforce-status-line), and the plugin's hook sends
them). The limits belong to your own plan and include use outside work. They are sent unless you run `harnessforce login --usage-limits off`; `--usage-limits on` sends them again.
With them off, a turn is sent without them, including a turn that was still waiting to be sent. They are not
sent either when `~/.harnessforce/config.json` cannot be read.

## Claude Code status line (`harnessforce status-line`)

Claude Code gives its usage limits only to the status line command. `harnessforce login` therefore sets
`statusLine.command` in the user settings to `<launcher> status-line`, keeping the other keys of `statusLine`, and
records the status line it replaced in `~/.harnessforce/status-line.json`. The command keeps the used percentage and
reset time of each window in `~/.harnessforce/claude-rate-limits/`, then runs your own status line with the same
input, so what you see stays the same. It makes no network request. `harnessforce logout` puts your status line
back.

If something else replaces the status line afterwards, a later login leaves it, and `login` and `status` say that
Claude Code usage limits are not collected. `harnessforce login --usage-limits on` wraps the new one. A status line
set in a project's or managed settings takes the place of the user's, and no limits are collected there.

## Codex `SessionStart` hook (`harnessforce hook session-start`)

Codex runs this command through the `[[hooks.SessionStart]]` entry that `harnessforce login` writes into Codex's
`config.toml`, or that an organization distributes in `/etc/codex/requirements.toml`. It uses only `session_id`,
`cwd` and `source` from the JSON on stdin, and:

- sends the session registration (`agent` is `codex`) only when `source` is `startup`, `clear`, `fork` or missing
  (a forked session is a new thread with a new session ID).
- when the `env` of the Claude Code managed settings file (`managed-settings.json` and the `.json` files in
  `managed-settings.d/` not starting with `.`, the last value winning) has `HARNESSFORCE_INGEST_KEY`, sends with that Workspace key
  to that file's `HARNESSFORCE_ENDPOINT` without reading the keychain, and never claims `source=cli`. The process
  environment's `HARNESSFORCE_INGEST_KEY` is never used.
- otherwise sends only to the ingest origin that `harnessforce login` pinned, with the user ingest key from the
  keychain. The Workspace and the endpoint come from `HARNESSFORCE_WORKSPACE_ID` and `HARNESSFORCE_ENDPOINT`, or
  from the Claude Code user settings that `harnessforce login` wrote. When `HARNESSFORCE_ISSUE` is a valid
  identifier (`harnessforce run --issue` sets it), the registration claims `source=cli` with that Issue.
- prints `{"hookSpecificOutput": {...}}` carrying `harnessforce agent_session_id: <id>` so the agent knows its session
  ID. When it cannot send, it adds one warning as `systemMessage`, which Codex shows in its UI, and writes it to
  stderr: a revoked key (401), sending not set up, an invalid endpoint, no key in the keychain, a destination
  that differs from the pinned origin, a keychain that could not be read within 1 second, or a failed
  registration. Only `startup`, `clear`, `fork` and a missing `source` show a warning.
- never fails the session: any error ends with exit code 0, and nothing is sent outside a git repository.

## What is never sent

The settings a preset decides, and the value each shows with `harnessforce config get <setting>` (generated from the code; `harnessforce config preset metadata|team` writes the preset column, and `require-link`, `omit-config-and-usage` and `plugin-auto-update` only on the first choice, so choosing again keeps a value you set):

<!-- defaults-table:begin -->
| Setting | No preset chosen | `metadata` preset | `team` preset |
| --- | --- | --- | --- |
| `send-content` | off | off | on |
| `send-recordings` | off | off | on |
| `mcp` | off | off | on |
| `session-context` | full | minimal | full |
| `require-link` | on | on | off |
| `omit-config-and-usage` | on | off | off |
| `repository-rules` | on | off | on |
| `plugin-auto-update` | on | off | on |
<!-- defaults-table:end -->

On a machine that sends the config snapshot, `repository-rules` lets the SessionStart hooks run `harnessforce rules build` when the rules or tool settings of a
repository change. It starts your own agent once, with your login and usage allowance and with no tool that runs commands or reads files, gives it those
tracked files (so their content reaches your agent's model provider, not Harnessforce), and sends only the globs,
regular expressions, counts and identifiers it returns, with the config snapshot.
`harnessforce config set repository-rules off` stops it.

`harnessforce run` never turns on prompt or body logging. `harnessforce login` sets `OTEL_LOG_USER_PROMPTS`,
`OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS` and `OTEL_LOG_TOOL_CONTENT` in the Claude Code user
settings to `1` only for the categories the Workspace stores (prompts, and model responses with tool input and
output), and only when this machine chose to send them: the team preset does, the metadata preset does not, and a
machine set up before presets existed keeps its choice. `harnessforce login` then says how to stop. It writes nothing
until a preset is chosen. After
`harnessforce config set send-content off`, or when it cannot read `~/.harnessforce/config.json`,
`harnessforce login` writes all four as `0` (and Codex's `log_user_prompt` and `log_agent_responses` as
`false`), so a value left from an earlier run cannot keep sending. `OTEL_LOG_RAW_API_BODIES` is never written.
With send-content off, if Claude Code still sees any of these five variables on (some Claude Code versions let a
repository's `.claude/settings.json` override the user settings), `harnessforce otel-headers` gives Claude Code no
key, the user key or the key that managed settings ship, so that session sends no telemetry. A variable that the
managed settings file sets is the organization's choice and is not checked.
For a Workspace that stores no content, `harnessforce login` writes `0` even then, prints the reason, and
still exits 0. `harnessforce import` never sends content. `harnessforce run`
never puts the user key or the API token in the agent's environment, arguments or settings. Keys and
tokens are sent only to the origins pinned by `harnessforce login`.

## The fixed location of the CLI

With nvm or mise, `npm install -g` puts the CLI under the current Node.js version, so switching versions removes
`harnessforce` from `PATH` even though the old install stays on disk. Every `harnessforce` command therefore keeps
two files in a directory that does not depend on the Node.js version: `${XDG_DATA_HOME:-~/.local/share}/harnessforce/bin/`
on macOS and Linux, `%LOCALAPPDATA%\harnessforce\bin\` on Windows.

- `cli.json` holds `{"entry": "<path of the CLI's dist/bin.js>"}`. The plugin hooks run that entry with their own
  Node.js when `harnessforce` is not on `PATH`.
- The launcher (`harnessforce`, or `harnessforce.cmd` on Windows) runs the entry with the `node` on `PATH`.
  `harnessforce login` writes its absolute path into `otelHeadersHelper` and the Codex hook commands. On Windows it
  sets `NoDefaultCurrentDirectoryInExePath` so that `cmd.exe` does not run a `node.exe` from the repository.

Each command points the files at the `@harnessforce/cli` found on `PATH`; when there is none, it keeps the CLI the
files point at while that file exists, and otherwise uses itself. It never points them at an `npx` copy or at a
copy inside the repository of the current directory. Removing the old Node.js version (`mise prune`,
`nvm uninstall`) also removes that CLI; the plugin then warns at session start, and running `/harnessforce:setup`
again installs the CLI and rewrites the files.

## CLI credentials (`harnessforce login`, `harnessforce otel-headers`)

`harnessforce login [--port <port>] [--no-plugin-auto-update]` connects this machine to a Harnessforce Workspace. Before
opening the browser it prints the URL, that it waits up to 5 minutes, and that Ctrl+C cancels (exit 130, nothing
changed). It ends with `Next: run \`harnessforce import\` to send your past sessions`. While the Workspace has no
repository assigned to a project, it instead ends with `Next: once repositories are assigned to a project at <url>, run
\`harnessforce import\` to send your past sessions`, where `<url>` is the page that `harnessforce status` shows for
connecting the GitHub App while it is not connected, and otherwise for assigning repositories. Without that page it says
`in Harnessforce` instead of `at <url>`.

The Claude Code plugin's hooks use the key that `harnessforce login` stores only when no other key is set: a
Workspace ingest key in the managed settings comes first, then an `ingest_key` set in the `harnessforce` plugin's
settings, then this key (see [The ingest key](https://github.com/lambda-script/harnessforce-agent/tree/main/plugins/harnessforce#the-ingest-key)). The login itself:

1. It checks the OS keychain first: macOS Keychain (through `/usr/bin/security`) or the Windows
   Credential Manager (through Windows PowerShell). The CLI has no native module, and reads the keys
   that earlier versions saved without logging in again; on macOS the first read of such a key may ask
   you once to allow `security`. On Linux it writes and deletes
   a non-secret `availability-probe` item in the Secret Service (GNOME Keyring or KWallet), waiting at
   most 60 seconds for you to unlock it, and saves there when that works. With KWallet it also says
   which window asks for the password: KWallet shows one unlock window at a time, so an earlier
   unanswered window behind other windows keeps the new one from appearing. Otherwise, as on a machine
   reached only over SSH, it saves to the kernel's persistent keyring, which lives in memory and is
   cleared on reboot or after a period of disuse; run `harnessforce login` again then. Without either
   store it stops. Keys are never written to a plain file.
2. It logs in with the browser: OAuth 2.0 authorization code with PKCE, a `127.0.0.1:8080` loopback
   redirect (`--port <port>` changes the port), the endpoint discovered from
   `/.well-known/oauth-authorization-server`, and a 5 minute wait. When the port is already in use it
   stops instead of moving to another port. If the browser cannot be opened, it prints the URL.
3. It asks `POST <base URL>/api/v1/cli/credentials` for a user ingest key and an API token (a 1 hour
   access token and a 90 day refresh token). It also sends the SHA-256 hashes of the ingest keys and of
   the API tokens' refresh tokens already in the keychain (at most 100 of each), so the old key and
   token for the chosen Workspace on this machine are revoked. Keys and tokens on other machines stay
   valid.
4. It stores both under the keychain service `harnessforce` as `<workspace_id>:ingest-key` and
   `<workspace_id>:api-token` (a JSON object with the access token, the refresh token and their
   expiries), and pins the ingest endpoint origin as `<workspace_id>:ingest-origin`
   and the base URL origin as `<workspace_id>:url-origin`. It deletes both origins first and writes
   them last, so a failure part way never pairs an old origin with a new key or token. After saving to
   the Secret Service it deletes the same Workspace's items from the kernel keyring. Later commands read
   a Workspace from the kernel keyring when it holds the ingest key there, and from the Secret Service
   otherwise. Only `harnessforce login`, `run` and `import` ask a locked Secret Service for an unlock;
   hooks and `harnessforce otel-headers` check the lock over D-Bus first and treat a locked item as
   missing.
5. It updates the Claude Code user settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`),
   changing only these keys:
   - `env`: the OTel exporter variables, `HARNESSFORCE_URL`, `HARNESSFORCE_ENDPOINT` and
     `HARNESSFORCE_WORKSPACE_ID`, but no key, and the four `OTEL_LOG_*` content variables: `1` for a category
     the send-content setting turns on and the Workspace stores, `0` otherwise. It also sets
     `OTEL_LOGS_EXPORT_INTERVAL`, `OTEL_TRACES_EXPORT_INTERVAL` and `OTEL_METRIC_EXPORT_INTERVAL` to `60000`,
     replacing values you set there, so Claude Code sends each signal once a minute instead of logs and traces
     every 5 seconds. Events therefore reach Harnessforce up to a minute later. It also sets
     `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` to `6000` (a larger value of yours is kept), the time Claude Code gives
     all `SessionEnd` hooks together, your own included, instead of 1.5 seconds (`harnessforce logout` leaves it), so that the plugin can make
     `claude -p` wait at exit until its telemetry is sent; that run ends about 5 seconds later than without the
     plugin. What Claude Code has not sent by then can be lost, and so can the
     last minute when it stops without exiting normally. Codex's `config.toml` has no key for this; see
     `harnessforce run` below.
   - `otelHeadersHelper`: `<launcher> otel-headers`, where `<launcher>` is the launcher in the fixed location
     below, or `harnessforce otel-headers` when the launcher does not point at this CLI or its path needs quoting
     (a space, as in `C:\Users\John Doe`)
   - `enabledPlugins["harnessforce@harnessforce-agent"]`, and `enabledPlugins["harnessforce-mcp@harnessforce-agent"]`
     as the device's `mcp` choice says. When it is on and Claude Code does not have the `harnessforce-mcp`
     plugin, login installs it itself (internally `claude plugin install harnessforce-mcp@harnessforce-agent`). Users turn
     it on or off with `harnessforce config set mcp on|off`, which needs no login, or with `--mcp on|off` at a login,
     never by installing the plugin by hand. See [The MCP server](#the-mcp-server)
   - `extraKnownMarketplaces["harnessforce-agent"]` (or `additionalMarketplaces` when only that alias is
     present): the GitHub source, and, only when the entry has no `autoUpdate` boolean yet, `autoUpdate`
     from `plugin_auto_update` in `~/.harnessforce/config.json`: `true`, so Claude Code updates the plugin in
     the background, or `false` with `source.ref` set to the commit of the release tag
     `@harnessforce/claude-code-plugin@<version>` (the tag name on Claude Code before 2.1.324). A boolean
     already there, such as one you set in `/plugin`, is kept. `--plugin-version <version>` rewrites
     `source.ref` to that version's tag, and `--no-plugin-auto-update` pins like
     `harnessforce config set plugin-auto-update off`.
   - `statusLine`, only when its `command` starts with `harnessforce usage-limits`: an early CLI wrapped
     your status line with this command, which no longer exists, so the status line shows nothing. It
     first copies the settings file to `settings.json.harnessforce-backup-<UTC time>` (mode `0600`),
     then restores the status line recorded in `~/.harnessforce/usage-limits.json`, or removes the key
     when none was recorded, and prints one line saying which. If the backup cannot be written, the
     status line and the record are left as they are so that the next run can retry. Every successful
     run that leaves no such status line also deletes the leftover `~/.harnessforce/usage-limits.json`
     and `usage-limits-state.json`.
   - `statusLine`, unless this machine does not send the usage limits: see
     [`harnessforce status-line`](#claude-code-status-line-harnessforce-status-line)
6. It updates the Codex `config.toml` (`$CODEX_HOME` when it is an absolute path, otherwise `~/.codex`),
   changing only these items and keeping every other key and comment:
   - `[otel].exporter` and `[otel].trace_exporter`: OTLP/HTTP (`protocol = "binary"`) to the ingest endpoint's
     `/v1/logs` and `/v1/traces`, without `headers`, so Codex sessions and traces reach Harnessforce. Codex
     sends no traces unless `trace_exporter` is set. A `headers` table with the key that an earlier version
     of `harnessforce login` wrote is removed. `log_user_prompt` and `log_agent_responses` are set to `true`
     for a category the send-content setting turns on and the Workspace stores, and `false` otherwise
   - `[otel].headers_helper`: `<launcher> otel-headers --agent codex`, or `harnessforce otel-headers --agent codex`
     when the launcher is not used (on Windows, the `harnessforce.cmd` forms). Codex runs it at start and every
     29 minutes and adds its `Authorization` header to every OTLP/HTTP exporter, including an OTLP/HTTP
     `metrics_exporter` of your own
   - `[[hooks.SessionStart]]`: a handler that runs `harnessforce hook session-start`
   - `[[hooks.UserPromptSubmit]]`: a handler that runs `harnessforce hook user-prompt-submit` asynchronously
   - `[[hooks.SubagentStart]]`: a handler that runs `harnessforce hook subagent-start` asynchronously
   - `[[hooks.PostToolUse]]`: a handler with `matcher = "^(apply_patch|Bash)$"` that runs
     `harnessforce hook post-tool-use` asynchronously. An earlier `matcher = "^apply_patch$"` is replaced; a
     matcher you changed is kept
   - `[[hooks.Stop]]`: a handler that runs `harnessforce hook stop` asynchronously
   - `[[hooks.PermissionRequest]]`, `[[hooks.PostToolUse]]`, `[[hooks.UserPromptSubmit]]`, `[[hooks.Stop]]` and
     `[[hooks.SessionEnd]]`: a handler that runs `harnessforce hook session-wait`, asynchronously except at
     `SessionEnd`. It sends when the agent starts and stops waiting for you (a permission prompt, or the end of a
     turn) to `/v1/sessions/waits`: the agent, session ID, kind, start or end, time, and for a permission the name
     of the tool. A wait that could not be sent is not sent again
   - `[mcp_servers.harnessforce]`: `url = "<base URL>/mcp"`, written only while the device's `mcp` choice is on
     (`harnessforce config set mcp on`); when it is off, an existing entry is removed

   The file is written through a temporary file in the same directory and renamed into place, with mode
   `0600`. Running `harnessforce login` again replaces only these items. Restart Codex afterwards,
   trust the hooks with `/hooks` (Codex runs an untrusted hook only after you review it), and run
   `codex mcp login harnessforce` when the MCP server is on. It also shows the two commands that install the plugin's
   skills in Codex: `codex plugin marketplace add lambda-script/harnessforce-agent` and
   `codex plugin add harnessforce@harnessforce-agent`, followed by how to pin the plugin: remove the marketplace with
   `codex plugin marketplace remove harnessforce-agent` and add it again with
   `--ref @harnessforce/claude-code-plugin@<version>`, with the version `codex plugin list` shows (Codex 0.172.0
   reinstalled the plugin at startup after the marketplace changed, and did not reinstall it from a pinned
   marketplace). When `codex --version` is older than 0.170.0,
   it prints one line asking you to update Codex before the last line, and still exits 0.

   In Codex, `$harnessforce:setup` (a skill of the plugin) runs `harnessforce login` for you and does not repeat
   the plugin install and pin lines, because the plugin is already installed; it asks you to restart Codex,
   trust the hooks when Codex asks (or in `/hooks`), and run `codex mcp login harnessforce` when the MCP server
   is on.

`harnessforce otel-headers` prints `{"Authorization":"Bearer <key>"}`. The key is `HARNESSFORCE_INGEST_KEY` from
the managed settings file when that is set, and otherwise the user key for
`HARNESSFORCE_WORKSPACE_ID` from the keychain. If
there is no key, it prints nothing and exits 3. The user key is printed only when every destination
variable that is set (`HARNESSFORCE_ENDPOINT`, `OTEL_EXPORTER_OTLP_ENDPOINT` and the per-signal
`OTEL_EXPORTER_OTLP_*_ENDPOINT`) has the pinned origin. This stops a repository's
`.claude/settings.json` `env` from pointing the hook at another host to collect the key. Otherwise it
writes `harnessforce: user key withheld (destination not verified)` to stderr and exits 4. Run
`harnessforce login` again to re-pin. While the CLI version is unsupported it exits 5 without reading
the keychain, and any other failure (such as an unavailable keychain) exits 1.

`harnessforce otel-headers --agent codex` uses the same exit codes and the same move from the kernel keyring,
with these differences. It reads only the user key, for `HARNESSFORCE_WORKSPACE_ID` from the environment or
else from the `env` of the Claude Code user settings. It reads `config.toml` in the current directory, which
is `CODEX_HOME` when Codex runs it, and prints the key only when every OTLP/HTTP exporter there (`exporter`,
`trace_exporter` and `metrics_exporter`) sends to the pinned origin. For an exporter with an empty
`endpoint`, Codex uses `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` or else `OTEL_EXPORTER_OTLP_ENDPOINT`, so that
value is checked instead. A missing or unreadable `config.toml`, no OTLP/HTTP exporter, or an empty
`endpoint` with neither variable exits 4. While it fails, Codex stops sending OTLP telemetry and writes one
warning to its stderr. Its output also has `"Harnessforce-Send-Content"`, `"on"` or `"off"` as
`send_content` in `~/.harnessforce/config.json` says (`on` when the file or the value is missing; a
machine that sends nothing because no preset is chosen still sends nothing, and `harnessforce config get send-content`
prints `off` there).
When that file cannot be read, is not a JSON object, or `send_content` is not
`true` or `false`, the header is `off` and the key is still printed with exit 0. Codex emits tool arguments
and output whatever `log_user_prompt` and `log_agent_responses` say. Harnessforce's local forwarder removes
them before sending when this machine does not send content, so this retired helper is not what keeps them
off the network. Codex runs the helper at start and every 29 minutes, so a changed
setting reaches it at the next run.

### When the login fails

`harnessforce login` says what went wrong and what to do next. The settings and keys on this machine stay as they
were in each of these cases:

| What happened | What to do |
| --- | --- |
| This machine could not reach Harnessforce | Check the network connection, VPN and proxy, then log in again |
| Harnessforce failed on its side (HTTP 5xx) | Wait a few minutes, then log in again |
| Harnessforce refused the login (HTTP 4xx) | Update the CLI and log in again. If it is refused again, contact a Workspace administrator. After HTTP 429, wait a minute instead |
| The CLI cannot use the answer | Update the CLI and log in again |

The message has the HTTP status, and never a key, a token or the query of a URL.

### The MCP server

`harnessforce config set mcp on` sets up the Harnessforce MCP server in Claude Code and Codex at once, on a machine
that is logged in. It does not log in again and does not touch the ingest key. It installs the `harnessforce-mcp`
plugin first, then writes the Claude Code user settings, Codex's `config.toml` and the `mcp` choice together; when
the plugin cannot be installed, or one of the files cannot be written, it leaves all three as they were, exits 1
and says what to run. Then it prints the steps that remain for each agent: reload or restart, log in to the MCP
server, and choose the one Project the tools read. `harnessforce config set mcp off` undoes both agents and needs
no network.

`harnessforce status` shows the server each agent uses and, when the choice and an agent differ, the command that
fixes it. The CLI cannot see whether an agent is logged in to the MCP server or which Project it reads, so it
prints how to check them. To read another Project, or several at once, see the
[`harnessforce-mcp` plugin](https://github.com/lambda-script/harnessforce-agent/tree/main/plugins/harnessforce-mcp#choose-the-project).

### Refreshing the API token

`harnessforce import` and `harnessforce run --issue` call the Read API with the access token. When it has expired, or the
Read API answers 401 once, they take `~/.harnessforce/token.lock`, read the keychain again (another
process may have refreshed already), and exchange the refresh token at the `token_endpoint` from the
authorization server metadata of the base URL, only when that endpoint is on the pinned base URL
origin. The new pair replaces `<workspace_id>:api-token`. A lock older than 60 seconds is treated as
abandoned, and waiting more than 30 seconds for it counts as a failed refresh. If the refresh fails, or
the refreshed token is also answered with 401, they stop with
"Your login has expired. Run `harnessforce login`".

## Updates

Every request to Harnessforce carries `User-Agent: harnessforce-cli/<version>` and nothing else about
the machine. The server answers with the update status, which is kept in
`~/.harnessforce/update-status.json`:

- A newer version is shown once a day after a command (not with `NO_UPDATE_NOTIFIER` or `CI`).
- After a security fix, the date this version stops sending is shown after every command.
- An unsupported version sends nothing: sending commands exit 1, `harnessforce run` starts the agent
  without the Harnessforce environment, `harnessforce otel-headers` (with or without `--agent codex`) exits 5
  without a key, and the Codex
  hook registers nothing. After 24 hours it checks again with `GET /v1/client-status`, without
  credentials.

Update with `npm install -g @harnessforce/cli@latest`. The CLI never replaces itself.

## Launching an agent for an Issue (`harnessforce run`)

`harnessforce run --issue <identifier> -- <agent> [args]` links the session to an Issue before it starts:

1. It reads the Read API base URL (`HARNESSFORCE_URL`, then `env.HARNESSFORCE_URL` in the Claude Code user
   settings, then the build default), the ingest endpoint (`HARNESSFORCE_ENDPOINT`, then the user
   settings) and the Workspace (`HARNESSFORCE_WORKSPACE_ID`, then the user settings). Before sending
   anything it checks, in order: the keychain, the Workspace, its user key, the ingest endpoint and its
   scheme, the ingest origin pinned by `harnessforce login`, the API token, the Read API scheme, and the Read API
   origin pinned by `harnessforce login`. The first failed check stops it, usually asking you to run `harnessforce login`.
2. It resolves the Issue with `GET /api/v1/issues/{identifier}` and the stored API token. If the Issue
   does not exist, it prints up to 10 candidates from `GET /api/v1/issues?query=<identifier>` and stops.
3. It computes the config snapshot ID locally with the same collection as the SessionStart hook.
4. It starts the agent with `HARNESSFORCE_WORKSPACE_ID`, `HARNESSFORCE_ENDPOINT`,
   `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, telemetry and traces
   enabled, `HARNESSFORCE_ISSUE`, and `OTEL_RESOURCE_ATTRIBUTES` carrying `hf.issue.identifier`,
   `hf.vcs.repository`, `hf.vcs.branch`, `hf.vcs.commit` and `hf.agent.config_version`. It removes
   `OTEL_EXPORTER_OTLP_HEADERS` and the per-signal `*_HEADERS`, `*_ENDPOINT` and `*_PROTOCOL` variables
   inherited from the shell. The user key and the API token are never put in the agent's environment,
   arguments or settings: Claude Code gets the key only through `otelHeadersHelper` (`harnessforce otel-headers`).
5. For Claude Code (`claude`), the same values also go in a settings file passed as
   `--settings <absolute path>` before your arguments, because settings files can override the shell.
   The file is created with mode 0600 in the temp directory and deleted when the agent exits.
   `HARNESSFORCE_ISSUE` tells the plugin hook to register the session with `source=cli`.
   For Codex (`codex`, `codex.exe`, `codex.cmd`), only `HARNESSFORCE_WORKSPACE_ID`, `HARNESSFORCE_ENDPOINT` and
   `HARNESSFORCE_ISSUE` are set, no settings file is passed, and `--no-daemon` is put before your arguments
   unless you passed it. Codex otherwise runs the session in its shared background server, which keeps running
   after Codex exits and does not get the variables of a later `harnessforce run`, so the hook is not expected to
   see the Issue. A Codex started with `--no-daemon` ends its work when you exit it. `OTEL_BLRP_SCHEDULE_DELAY` is
   not set, so Codex uses its default of one second, or the value in your shell: Codex waits at most 500 ms to send
   at exit, so a longer interval can lose the end of a session and all of a shorter one. Codex does not read `CLAUDE_CODE_*` or
   `OTEL_RESOURCE_ATTRIBUTES`, and an `OTEL_EXPORTER_OTLP_ENDPOINT` would replace the endpoint of the `[otel]`
   exporter that `harnessforce login` writes into Codex's `config.toml`, so the request could go out without its
   header. The Issue is linked by the Codex `SessionStart` hook, which reads `HARNESSFORCE_ISSUE`. The other
   variables of your own shell are left as they are for Codex.
6. The agent is found on `PATH` (with `PATHEXT` on Windows), or used as given when the command contains a
   path separator. On Windows, `.cmd` and `.bat` files (such as npm's `claude.cmd`) are started through
   `%ComSpec% /d /s /c` with every argument quoted; arguments containing `"`, `%`, `!` or a newline are
   refused.

It exits with the agent's exit code. Prompt and body logging are never turned on.

## Importing past sessions (`harnessforce import`)

`harnessforce import` sends metadata of past Claude Code and Codex sessions on this machine to Harnessforce,
so that work done before the plugin was installed can be linked to issues too. Run `harnessforce login` first.

- For Claude Code it reads the transcripts in `~/.claude/projects/<project>/<session>.jsonl`, or under
  the `CLAUDE_CONFIG_DIR` set in the `env` of the managed settings file or of `~/.claude/settings.json`.
  The `CLAUDE_CONFIG_DIR` of the process environment is not read, because a repository's
  `.claude/settings.json` can change it. `--claude-config-dir <dir>` reads the transcripts under
  an absolute path you give on the command line instead, and wins over the settings.
- For Codex it reads the rollouts in `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. `CODEX_HOME` is not
  read, for the same reason; `--codex-home <dir>` reads `<dir>/sessions` (an absolute path you give on
  the command line) instead. `archived_sessions` is not read. Compressed rollouts (`.jsonl.zst`) are read
  when the Node.js running `harnessforce` can decompress zstd (22.15 or later, 23.8 or later on 23.x);
  a `.jsonl.zst` next to a `.jsonl` of the same name is skipped. On an older Node.js the compressed ones
  in the import window are counted and reported instead.
- The formats are not documented, so the parsers are versioned (`parser_version`), and unreadable lines
  and files are skipped and counted.
- Only these values are sent: agent, session ID, start and end time, repository, branch, the most used
  model, input and output token counts, the cache read and cache write token counts (a Codex rollout has no
  cache write count, so a Codex session sends only the cache reads), and the number of calls per tool. Claude
  Code sessions also send the first prompt ID and the number of failures per tool. Codex sessions also
  send the commit the session started on, and no failure counts, because a rollout does not keep whether
  every call succeeded. Prompts, responses and tool inputs and outputs are never sent.
- For a Claude Code session that worked on more than the branch it started on (for example, started on
  `main` and then cut a branch), it also sends the session's work locations to
  `POST <HARNESSFORCE_ENDPOINT>/v1/sessions/locations`, so that the session links to the pull request
  of that branch: the agent, the session ID, and up to the 10 newest branches the user and assistant lines
  record (`gitBranch`, without a detached `HEAD`) while their `cwd` stays at or under the directory the
  session started in; from the first line outside it on, no branch is read, so a branch of a repository
  outside that directory is never sent. Each is paired with the session's repository. Paths, commits and
  file names are not sent. They are sent after all sessions were sent, on every run, including for
  sessions already imported; Harnessforce stores the same pair only once. Codex rollouts record the branch
  only once per session, so Codex sessions send no work locations.
- Only sessions whose `cwd` is in a repository that is connected to the GitHub App and assigned to a
  project are sent, because Harnessforce does not store sessions of other repositories. These
  repositories come from `GET <HARNESSFORCE_URL>/api/v1/repositories` (all pages) and the import
  window from `session_import_days` (`GET <HARNESSFORCE_URL>/api/v1/workspace`), both with the API
  token. The API token is sent only when the origin of `HARNESSFORCE_URL` matches the one pinned by
  `harnessforce login`; otherwise nothing is sent and it asks you to run `harnessforce login`.
- Sessions are sent 100 at a time to `POST <HARNESSFORCE_ENDPOINT>/v1/imports/sessions` with the user
  ingest key, only when the endpoint origin matches the one pinned by `harnessforce login`. `429` and `503` are
  retried up to 3 times after `Retry-After` (at most 60 seconds).
- Sessions that are not sent are counted by the first reason that applies (already sent, outside the
  import window, outside a git repository, repository not assigned to a project) and printed on one line.
  When nothing was imported because the repository is not assigned to a project, it says to connect it
  to the GitHub App and assign it to a project in Harnessforce.
- After the totals it prints a `Repositories:` list, one line per repository (sorted by name):
  the Workspace and project its sessions go to (`not sent` when this machine does not send it) and the
  counts of imported, already sent, invalid-format, unreadable and not-assigned sessions. `--json` prints
  `{"workspaces": [{workspace_id, imported, invalid, skipped_lines, skipped_files, not_imported, repositories}]}`
  instead of the text, one entry per logged-in Workspace whose sending finished (a Workspace stopped by a
  limit or a failure is left out and the exit code is 1; when it stops before reading, stdout stays empty).
  A repository's destination is where its sessions go, so a repository with only unreadable Codex sessions
  still shows it. The per-repository `imported` counts what was sent and not rejected, which equals the total
  unless Harnessforce accepts fewer elements than it was sent.
- Sent sessions are recorded in `~/.harnessforce/import-state.json` per Workspace and ingest endpoint,
  so running it again continues where it stopped and never sends a session twice to the same place.
  Sessions dropped because of the monthly event limit or a read-only Workspace are not recorded and
  are sent by a later run.

The Workspace, the connection URL and the ingest endpoint come from `HARNESSFORCE_WORKSPACE_ID`,
`HARNESSFORCE_URL` and `HARNESSFORCE_ENDPOINT` in the environment, and otherwise from the `env` that
`harnessforce login` wrote to the Claude Code user settings.

## Codex cloud tasks (`harnessforce collect`)

Codex cloud tasks run neither plugin hooks nor OpenTelemetry, so the CLI in the task's VM reads the Codex session
records itself and sends them. On a machine without the cloud marker (`~/.harnessforce/cloud.json`), `harnessforce
collect` sends nothing, writes nothing, and exits 0, so a local Codex that reads the same `AGENTS.md` line is recorded
by its hooks as before and is not counted twice.

Set up the Codex cloud environment once:

1. **Network secret.** In the environment settings (or your Personal vault), add a network secret named
   `HARNESSFORCE_INGEST_KEY` whose value is your Harnessforce ingest key and whose allowed domain is
   `ingest.harnessforce.dev`. The VM only sees a placeholder; the environment's proxy puts the real key on requests to
   that host. Use a user ingest key issued for the cloud in a Personal vault, and a Workspace ingest key in a shared
   environment (sessions sent with a Workspace key have no member, and their token counts are not imported).
2. **Environment variable.** Add `BASH_ENV=/root/.harnessforce/cloud/bash-env.sh` (the path `harnessforce collect
   setup codex` prints, for the VM's user) so each shell command of the agent restarts the collector if it stopped.
3. **Setup script.** Paste, with the version pinned:

   ```bash
   npm install -g @harnessforce/cli@0.17.0
   harnessforce collect setup codex
   ```

4. **`AGENTS.md`.** Add this line to the repository's `AGENTS.md`:

   ```markdown
   - Before you finish a task, run `harnessforce collect` once (it records this task in Harnessforce and never fails).
   ```

`harnessforce collect setup codex` writes the cloud marker, starts `harnessforce collect --watch` in the background,
writes the `BASH_ENV` script (also sourced from `~/.bashrc`), and points git's global `core.hooksPath` at hooks that run
the repository's own hooks (or those of the `core.hooksPath` set before) with the same arguments and exit code, and
record each commit from `post-commit`. A repository that sets its own `core.hooksPath` keeps it, and its commits are
recorded from the session records instead.

`harnessforce collect --watch` sends the running totals every 30 seconds while the marker exists, and only one runs
per VM. `harnessforce collect` sends them once. Both read the rollouts under `CODEX_HOME` (or `~/.codex`) and send, per
session, the registration, the repository, branch and commits, and the same summary as `harnessforce import` (model,
token counts, tool call counts). Values that did not change since the last send are not sent again. They send to the
ingest of the build (`ingest.harnessforce.dev` for the npm release) through the environment's HTTPS proxy and CA, with
the value of `HARNESSFORCE_INGEST_KEY` as the key; they never read the keychain, `~/.harnessforce` keys, or
`HARNESSFORCE_ENDPOINT`. They send what the `metadata` preset sends: no prompts, responses, tool input or output, and no
host CPU, memory, or disk, because the CLI cannot yet read the configuration of the key. Without the key, it prints one
line and sends nothing; when the ingest cannot be reached, the task goes on and the next interval sends again.

## Analyzing past sessions (`harnessforce insights`)

`harnessforce insights` reads the same transcripts and Codex rollouts as `harnessforce import` and turns each session into an analysis report:
interventions, loops that could be automated, and MCP server calls. Codex rollouts are analyzed with the same rules and
vocabulary and sent with `agent: "codex"`. Suggestions for each agent are made from that agent's sessions only (at least 10). Run `harnessforce login` first. The Viewer
role cannot use it.

- The categories come from public rules and a public vocabulary (`src/insights/analyze.ts`,
  `src/insights/vocabulary.ts`, `analyzer_version`), never from a model. Categories the transcript cannot
  tell apart (`approval`, `answer`) are reported as not measured, never as 0.
- `ci_relay` needs both a word that names CI (`CI`, `GitHub Actions`) and a sign of failure: a failure word near it in the
  prompt, or a failed CI check (`gh run view`, `gh pr checks`) as the output just before the prompt. "What is GitHub Actions?" is
  not a relay; "GitHub Actions is failing" is. `continue`, `ci_relay` and `review_relay` are decided in English, Japanese and
  Chinese (Simplified and Traditional), for example 继续 / 繼續 / 好的 / 可以 and CI 失败了 / CI 失敗了.
- Only the counts and medians of the analysis report are sent, to
  `POST <HARNESSFORCE_ENDPOINT>/v1/analysis-reports` with the user ingest key. Prompts, responses,
  commands, paths and error text never leave the machine.
- By default it analyzes sessions started in the last 30 days in repositories assigned to a project.
  `--all` analyzes every session, but still sends only sessions in repositories assigned to a project that started within
  `session_import_days`. Sessions that were not imported yet are imported first, like `harnessforce import`.
- Sending is fail-open: when Harnessforce cannot be reached, the reports stay in
  `~/.harnessforce/insights/unsent.json` and are sent by the next run. `401` and `403` delete the unsent
  reports and ask you to run `harnessforce login`.
- `--no-send`, or `{"insights": {"send_report": false}}` in `~/.harnessforce/config.json`, sends nothing.
  A config file it cannot read also sends nothing.
- It also counts usage per session (auto and manual context compactions, responses, cache reuse
  ratio, output tokens per model in the main and subagent transcripts). Codex rollouts do not say
  whether a compaction was automatic, so their auto and manual counts are `null` and only the total
  `compactions` is counted. These values are shown and written to `--json` and
  `~/.harnessforce/insights/analysis.json` only; they are never sent.
- In the same way, it counts per session the tool calls that a `PreToolUse` hook stopped (`hook_blocks`) and the
  tools that failed (`tool_failures`), by tool name only. Permission rules, your own rejections, MCP tools and Bash
  exit codes other than 126 and 127 are left out. A value it cannot tell is `null` and shown as not measured, never
  as 0: Codex rollouts do not say what stopped a call, and only its shell commands and file changes say whether they
  failed.
- `harnessforce insights record` stores a proposal for the agent of its evidence sessions, which must all be of one
  agent. A Codex proposal changes Codex's configuration (`AGENTS.md`, `.agents/skills/<name>/SKILL.md`, `config.toml` or
  `hooks.json`) at the user or repository scope; agent, command and CLAUDE.md changes and `usage.kind=model_choice`
  are rejected for Codex. A proposal for `hook_block=<hook>` or `tool_failure=<tool>` must name a hook or tool counted in
  its evidence sessions, and its body is rejected when it contains text in the form of a secret. Its application is detected with the Codex configuration collection based in `~/.codex`, not `CODEX_HOME`.
- `--json` also lists, for each recorded proposal whose application was detected, the value of its
  category in the 14 days before and after the detection time (`followups`). The difference is not
  a cause. Once a `--json` run outputs a follow-up whose after period has ended, later runs omit it.
- To send weekly without opening Claude Code, add the line that `harnessforce insights schedule`
  prints to your crontab yourself. Harnessforce never registers it. To stop, remove the line or set
  `send_report` to `false`.
- Everything it keeps is under `~/.harnessforce/insights/`; `harnessforce insights clear` deletes it.

## License

[Apache-2.0](https://github.com/lambda-script/harnessforce-agent/blob/main/LICENSE)
