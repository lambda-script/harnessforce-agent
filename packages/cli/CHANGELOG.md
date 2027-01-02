# @harnessforce/cli

## 0.18.0

### Minor Changes

- 363dbc1: `harnessforce allow` and `harnessforce session start` accept `--agent antigravity`. An Antigravity session follows
  what this machine chose for Claude Code, and sends no telemetry and no content.
- efe2dab: Each Claude Code turn now carries how much of your usage limits you have used and when each limit resets. `harnessforce login` wraps your Claude Code status line to read them, without changing what it shows; `harnessforce login --usage-limits off` leaves the limits out.
- 48bf333: In a Claude Code cloud session, `harnessforce recordings upload` no longer needs a login: it sends the recording only when the cloud ingest key in the environment's network secret allows recordings, and otherwise prints why and exits 0. Sending from a cloud session has not yet been confirmed against Harnessforce.
- 645a38b: At the end of each Codex turn, `harnessforce hook stop` sends the turn's context usage and window, compactions, and the size of attached images to `/v1/sessions/turns`, without any content.
- e73390b: Each Codex turn now carries how much of your usage limits you have used and when each limit resets; `harnessforce login --usage-limits off` leaves them out.
- edc7702: Record sessions of the Grok Build terminal UI as `grok_build`. The plugin's hooks read Grok Build's input, and
  `harnessforce allow` accepts `--agent grok_build`, which follows what you chose for Claude Code. The hooks in
  `hooks.json` are now in shell form (`node "…/harnessforce-hook.cjs" <event>`), because Grok Build ignores `args`.
- 3a0bbeb: Add `harnessforce recordings upload` to send a recording of the verification browser, and the `send-recordings` setting that turns it on (`harnessforce config set send-recordings on|off`; off unless you choose it or choose a preset that includes it).
- f5ded63: Add `harnessforce rules build`, which the SessionStart hooks start when the rules or tool settings of a repository change: your own agent turns them into globs, regular expressions and counts that go with the config snapshot. Turn it off with `harnessforce config set repository-rules off`.
- afe239f: The Claude Code and Codex hooks send when the agent starts and stops waiting for you (a permission prompt, or the end of a
  turn) to `/v1/sessions/waits`, so Harnessforce can show which session is waiting. Only the agent, the session ID, the kind,
  start or end, the time and, for a permission, the tool name are sent. With Codex, run `harnessforce login` again and trust
  the new hooks in `/hooks`.

### Patch Changes

- 51d2541: Link a Grok Build session to an Issue: `harnessforce session start` accepts `--agent grok_build`, which the Grok
  Build Agents Window needs.
- 036d7db: A short `claude -p` or Agent SDK run now keeps its tokens and cost even when sending is slow: the run waits up to
  about 3.6 seconds longer at exit than before. Run `harnessforce login` again to get the longer wait.
- d90f203: The Claude Code plugin counts the turns that ended on a rate limit and sends the number with the session usage
  summary (`limit_hits`). Only the count is sent, never the error text. Sessions without a screen (`claude -p`, the Agent SDK) send no number. When the server does not accept the count yet, the rest of the summary is still sent.
- 61b3b0b: Point the agent to `search_artifacts`, `get_metric_catalog` and `get_metric_series` for questions about merged pull
  requests and the trend of cost and other metrics, in the session context and when it blocks a command that counts past
  work.
- 7fa6c48: `harnessforce status` names each Codex hook that Codex does not run because it is not trusted, or changed
  since you trusted it. Codex skips such a hook without a message, and its sessions can be missing from Harnessforce.

## 0.17.0

### Minor Changes

- 00165f8: Record Codex cloud tasks with `harnessforce collect`. Run `harnessforce collect setup codex` in the environment's setup
  script: it marks the VM, starts `harnessforce collect --watch`, writes a `BASH_ENV` script that restarts it, and points
  git's `core.hooksPath` at hooks that keep running the repository's own hooks and record each commit. The collector
  reads the Codex rollouts and sends the registration, work locations and commits, and the session summary (model,
  tokens, tool calls) to the build's ingest through the environment's proxy, with `HARNESSFORCE_INGEST_KEY` (a network
  secret placeholder) as the key. It never reads the keychain or `HARNESSFORCE_ENDPOINT`, sends what the metadata preset
  sends, and never stops the task. On a machine without the cloud marker it does nothing.
- ce6250b: Read and write the OS keychain without a native module. The CLI no longer depends on `@napi-rs/keyring`: it uses
  `/usr/bin/security` on macOS, Windows PowerShell (`CredReadW`, `CredWriteW`, `CredDeleteW`) on Windows, and on Linux
  the Secret Service over D-Bus and `keyctl` (keyutils) for the kernel keyring. Keys saved by earlier versions are read
  as they are, so you do not log in again. On macOS the first read of such a key may ask you once to allow `security`;
  `harnessforce login`, `run`, `import` and `status` then save it again so later reads do not ask. On Linux without the
  Secret Service, install keyutils for `keyctl`.

### Patch Changes

- f19e7f3: The `harnessforce-mcp` plugin can now be installed in claude.ai: its MCP server URL is `https://harnessforce.dev/mcp` with nothing to replace, instead of `${HARNESSFORCE_URL:-https://harnessforce.dev}/mcp`, which claude.ai showed as a placeholder in the custom connector.
  
  The plugin no longer follows `HARNESSFORCE_URL` in Claude Code. On a machine logged in to another environment with `harnessforce login --url`, `harnessforce login` and `harnessforce config set mcp on` keep Claude Code connected to that environment: they leave the plugin off and add the MCP server `harnessforce` for that environment to the user scope, and remove it when the machine comes back to the default endpoint or turns the MCP server off. `harnessforce status` shows that server. Codex is not affected.
- Updated dependencies [28fc8ef]
  - @harnessforce/semconv@0.10.0

## 0.16.0

### Minor Changes

- 741d280: A `PreToolUse` hook for `Bash` in the Claude Code plugin and in Codex (`harnessforce hook pre-tool-use`, written to `config.toml` by `harnessforce login`) now blocks a command that counts past work itself, and names the Harnessforce MCP tools to use instead (`aggregate_sessions`, `list_sessions`, `search_logs`, `list_evaluations`), how to connect the MCP server, and that a value Harnessforce does not have is reported, not counted. It blocks `gh pr list` and `gh search prs` that take 100 or more pull requests including merged ones with `mergedAt`, `createdAt` or `closedAt`, and a bulk read of `~/.claude/projects` or `~/.codex/sessions` that counts the records. It does not read inside scripts or `bash -c`, `gh api`, or the same data taken in several smaller calls. The hook sends nothing. Set `HARNESSFORCE_SELF_COUNT_GUARD=off` in the environment of the agent to turn it off.
  
  The `SessionStart` context now says in one line, when the Harnessforce MCP server is set up but cannot be used, that the agent should ask the user to connect it in its first reply (`/mcp` in Claude Code, `codex mcp login harnessforce` in Codex) and not count past work itself in the meantime. Claude Code reads the state with `claude mcp get`, Codex with `codex mcp list --json`; when the state cannot be read, nothing is added.
- dfb5a9b: `harnessforce status` and the SessionStart warning of the Claude Code plugin and the Codex hook now say in one line when they run on a Node.js with unfixed security issues (before 22.24.0, 24.24.0 or 26.15.1, or a major that is no longer maintained, such as 18 and 20), and name the version to update to. Nothing stops: sessions are still registered. The `engines` of `@harnessforce/cli` now allow only the fixed lines (`^22.24.0 || ^24.24.0 || >=26.15.1`). Node.js 26.15.0 and earlier 26.x contain CVE-2026-143945, a memory corruption in V8's `JSON.parse` that the CLI and the hooks call on input from the agent and the server.

### Patch Changes

- 0c15aac: Ship the defaults each preset decides as `config-defaults.json` in the package, generated from the code that the CLI uses. The README, the CLI README and SECURITY.md embed the same generated table, and a test fails when a default or a document drifts.
- 7288307: The text the SessionStart hook injects in Claude Code and Codex now sends questions about how the work of the team and its agents runs (how many pull requests merge and how fast, token and CI cost, failure rates, their trend) to the Harnessforce MCP tools before the agent counts with `gh`, Git, or files, also when the question is in another language, a hunch, or a goal to reach. The agent names the values Harnessforce does not return before it counts them another way. A session whose Harnessforce MCP server offers only the sign-in tool is told how to connect, like a session without the server.

## 0.15.0

### Minor Changes

- 3493b63: `harnessforce status` now says in one line what this machine sends from the current repository, where, and why, and prints it with exit code 0 even when you are not logged in or the keychain cannot be read (`--json` still exits 1 there). On a machine that sends nothing because no preset is chosen, `harnessforce config get send-content` now prints `off` instead of `on`. What is sent has not changed.

### Patch Changes

- c429a7c: `harnessforce insights` counts human interventions more accurately. `ci_relay` now needs both a word that names CI and a sign of failure (in the prompt, or a failed CI check just before it), so "What is GitHub Actions?" is no longer counted as a relayed CI failure. Continue instructions, CI failures and review comments in Simplified and Traditional Chinese (继续, 繼續, 好的, 可以, CI 失败了, CI 失敗了) are counted instead of falling into `other`. `analyzer_version` is now 1.4.0.

## 0.14.0

### Minor Changes

- d288dc3: `harnessforce insights` counts the tool calls that a hook keeps stopping and the tools that keep failing across your sessions, and `harnessforce insights record` accepts suggestions for them. The counts stay on your machine.
- d1ce7df: `harnessforce config set mcp on` and `off` apply to Claude Code and Codex at once, without logging in again and without changing the ingest key, and print the steps that remain. When the `harnessforce-mcp` plugin cannot be installed, nothing is changed. `harnessforce status` shows the MCP server each agent uses, how to check its login and Project, and how to read another Project. A failed `harnessforce login` now says whether this machine could not reach Harnessforce, Harnessforce failed, or it refused the login, and what to do next.
- 5901aa8: The agent now answers questions about past work (who did what, cost, failures, stops, quality) from the Harnessforce MCP tools, and tells you once how to turn the MCP server on when it is off. In Claude Code it can also start `/harnessforce:insights` when you ask in words to look back on your sessions.

### Patch Changes

- Updated dependencies [5901aa8]
  - @harnessforce/semconv@0.9.0

## 0.13.0

### Minor Changes

- b113dda: The Claude Code and Codex hooks now read the Git reflog of each working tree the session worked in, when they note it and at the end of every turn, and record the SHAs of the commits the session made there (commit, amend, cherry-pick, the end of a rebase). Commit messages and authors are never read. Working tree paths are kept only in the session's file on this machine.
  
  At the end of a turn, the work locations and commits of each repository go to the Workspace that repository is decided for, with that Workspace's key. A Workspace other than the one the session is counted in first gets a registration of the session in that repository, and then only its work locations and commits: no cost, tokens, prompts, configuration or names of the other repositories. A session started outside a Git repository is registered in the first consented repository it works in, and that repository's Project becomes where it is counted. Work in a repository this machine cannot send yet is held for 7 days with the start, and sent once the repository can be sent.
  
  The Claude Code plugin hands the session's file to the new `harnessforce allow --work-state` and needs CLI 0.12.0 or later. With a Workspace key from managed settings, the plugin still sends everything noted to that Workspace itself.

## 0.12.0

### Minor Changes

- 33eaf71: A session that starts in a repository this machine cannot send yet (not assigned to a Project, assigned by more than one Workspace without `harnessforce link`, a Project you have not agreed to send, a list of repositories older than 7 days) or outside a repository with a GitHub remote is now held on this machine for 7 days instead of being dropped, in a file only you can read under `~/.harnessforce/`. The SessionStart line says the session is held and that `harnessforce import` brings in its cost. The decision is applied again at every hook, `harnessforce status`, `harnessforce link` and refresh of the repository list. `harnessforce status` (and `--json`) shows the held items per reason, with the command to run and when the oldest is discarded, and `harnessforce link` ends with how much held work of the repository was sent and a reminder that `harnessforce import` brings in the work whose records remain on this machine, including the cost of sessions sent from holds. These lines are in Japanese where the locale (`LC_ALL`, `LC_MESSAGES` or `LANG`) is Japanese.
  
  `harnessforce session start` and `harnessforce session candidates` now answer `outside_session_scope` only in a repository of another Project of the Workspace the session is counted in. From a repository another Workspace assigned, `session start` registers the session in that Workspace.
- 7769b2a: Each agent config directory can have its own preset. `harnessforce login --agent claude_code|codex --config-dir <path> --preset metadata|team` writes that agent's settings into the directory (its `CLAUDE_CONFIG_DIR` or `CODEX_HOME`) and records the preset for it in `~/.harnessforce/config.json` under `scopes`. Sessions whose `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is that directory follow it: the hooks, the Claude Code helper, the session registration's send configuration, `harnessforce import` and the Codex forwarder (including its `Harnessforce-Send-Content` header) decide with it. The Claude Code plugin also narrows the session context it injects when the CLI gives no answer. A directory's preset only narrows this machine's choices (content off, `harnessforce link` required, less session context), never widens them, so a repository that changes the environment cannot reach more than the machine allows. `--agent` alone configures only that agent; it refuses the flags that change this machine's choices, and a later `--config-dir` login without `--preset` keeps the directory's preset. `harnessforce insights` now reads the Codex rollouts of `~/.codex` and of every `CODEX_HOME` the Codex hooks recorded, judges each session with its directory's preset, and takes `--codex-home <absolute path>` to read one `CODEX_HOME` only.
- 946c1cd: `harnessforce import` now finds the repository of each line of a record when it imports it, instead of dropping the lines that leave the directory the session started in. A deleted worktree counts as the checkout that held it. Only the lines in repositories this machine sends to give work locations and commits, and a session that starts outside a repository is counted under the first repository it worked in.
  
  From the commit summary line that `git commit` prints (`[<branch> <short SHA>]`) in a Claude Code Bash result or a Codex command, `harnessforce import` takes the commit and resolves it to the full SHA in the repository. Nothing else of the output is read, kept or sent. A commit made with `git commit -q` prints no such line and is not found.
  
  A session's cost goes to one Workspace: the one its starting repository is sent to, or else the first one it worked in. Another Workspace whose repository the session worked in gets the session's registration, work locations and commits, without tokens or model. A session that worked only in repositories that are not sent is not imported; the end of `harnessforce import` lists, per repository, how many sessions were imported, linked from another repository's session, or not sent and why. The list is in Japanese where the locale (`LC_ALL`, `LC_MESSAGES` or `LANG`) is Japanese.
  
  Each imported session now carries `models`: the input, output and cache tokens of each model it used. A session work location carries `commits`.
- d8e9e51: `harnessforce import` now lists each repository it read, with the Workspace and project its sessions were sent to and how many sessions were imported, already sent, rejected for an invalid format, unreadable (Codex model or token count) or not assigned to a project. `--json` prints the same breakdown, with the totals by reason, as one JSON object. A repository this machine does not send shows `not sent`. Sessions that were dropped before their repository was known (outside the import window, outside a git repository) stay in the totals only.
  
  `--claude-config-dir <dir>` and `--codex-home <dir>` read the records of Claude Code and Codex from an absolute path you give on the command line, for machines that keep them away from `~/.claude` and `~/.codex`. The `CODEX_HOME` and `CLAUDE_CONFIG_DIR` of the process environment are still not read, because a repository's settings can change them.
- 3ec228b: The metadata preset now starts from sending nothing: choosing it for the first time turns `require-link` on and `plugin-auto-update` off, so only the repositories you link on this machine with `harnessforce link` are sent and the plugins stay on the installed release. The team preset keeps `require-link` off and `plugin-auto-update` on. As before, these two values are set only the first time a preset is chosen and are never changed by choosing a preset again; a machine that already chose metadata keeps its values and can turn them with `harnessforce config set require-link on` and `harnessforce config set plugin-auto-update off`.
  
  `harnessforce status` and `harnessforce config preset` now show what the chosen preset sets for `require-link`, `omit-config-and-usage` and `plugin-auto-update`, the command that matches a value that differs, and the `plugin-auto-update` choice itself (`--json` adds `collection.choices.plugin_auto_update`, `collection.preset.first_choice` and `collection.preset.first_choice_differences`).
  
  When `harnessforce login` writes `plugin-auto-update: off` for the first time from the metadata preset and cannot look up the release to pin to (`claude plugin list`, npm or GitHub cannot be reached), it no longer stops: it logs in without pinning and prints the command that pins later. A pin asked for with `--no-plugin-auto-update`, `--plugin-version` or an earlier `harnessforce config set plugin-auto-update off` still stops the login when it fails. The preset screen shows the values this machine keeps for `require-link` and `plugin-auto-update`, `harnessforce status` says when Claude Code still updates the plugin automatically while `plugin-auto-update` is off, and `harnessforce link` on a machine with `require-link` on says that sessions and agent processes started before the link are not sent until they are restarted.

### Patch Changes

- 7431dae: Keep Claude Code content on the machine after `send-content off` even when a repository's `.claude/settings.json` turns an `OTEL_LOG_*` content variable on: `harnessforce otel-headers` then gives Claude Code no key.
- 498a29e: Say what the implementation does after `send-content off`: Codex still emits tool arguments and output, and the local forwarder removes them before sending. Setup now also shows how to install a chosen CLI version instead of `@latest`.
- 1c8308c: Run the real-agent egress tests (`pnpm egress:real`) before each release, every week with the latest Claude Code and Codex, and on pull requests that change them. New scenarios cover content variables that a repository turns on, a session that moves to a repository of another workspace, and two `CODEX_HOME` directories.
- 7769b2a: The Codex forwarder now applies to each session the `[otel]` `log_user_prompt` and `log_agent_responses` of that session's own `CODEX_HOME`, instead of the `config.toml` of the `CODEX_HOME` the forwarder happened to be started with. The Codex hook records the session's `CODEX_HOME` with its decision; a session recorded by an earlier version still uses the forwarder's own `CODEX_HOME`. Turning content off on the machine (`harnessforce config set send-content off`) still stops it for every session.
- 32dfbb0: Point every way to turn the MCP server on or off at `harnessforce config set mcp on|off` (and `harnessforce login --mcp`): the help, the READMEs and the message shown when the plugin cannot be installed, which names `claude plugin install` only as a last resort.
  
  `harnessforce status` now shows the `mcp` choice, and says when the harnessforce-mcp plugin was disabled in `/plugin` while `mcp` is on, or enabled while `mcp` is off and the next login would remove it (a plain `harnessforce login` no longer turns it back on, and removes the entry instead of writing `false` when `mcp` is off). `harnessforce login --mcp on` or `--preset` turns a disabled entry back on, which also repairs the `false` that `@harnessforce/cli` 0.10.0 and 0.11.0 wrote when `mcp` was off.
- a341408: Correct the README: imported sessions send the cache read and write token counts, and the Codex `[mcp_servers.harnessforce]` entry is written only while MCP is on.
- Updated dependencies [946c1cd]
- Updated dependencies [b16b88d]
  - @harnessforce/semconv@0.8.0

## 0.11.0

### Minor Changes

- 1675486: Send only from repositories this machine is allowed to send. The CLI keeps a copy of the repositories assigned to Projects, decides per repository which Workspace a session goes to, and the hooks, `harnessforce otel-headers`, `harnessforce run`, `harnessforce import`, and `harnessforce insights` follow the same decision. Adds `harnessforce check`, `harnessforce allow` (called by the hooks), and `harnessforce config` for `require-link`, `omit-config-and-usage`, `include-project`, and `exclude-repository`. `harnessforce status` shows what this machine sends from the current directory.
- 3827492: Add `harnessforce session start`, `candidates` and `complete`. They link an agent session to an Issue with the API token
  of `harnessforce login`, so the record-session skill can record without the Harnessforce MCP server. `start` decides as
  `harnessforce check --issue` does before it registers the session (Issue, agent and session ID only). `candidates`
  searches the open Issues of the repository's Project and answers `already_asked` to the second call in a session, and
  `start` answers `forbidden` and `conflict` again without asking Harnessforce. On a machine that sends with a Workspace
  key from managed settings, every action answers `organization_managed`. `harnessforce version` now suggests
  `--version`.
- e0b24e9: Codex telemetry goes through a local forwarder (`harnessforce forward`) on `127.0.0.1`. The forwarder decides the session of each record and sends only the sessions the hooks allowed, with only the listed attributes, using the key of the Workspace the session goes to. `harnessforce login` points the Codex `[otel]` exporters at the forwarder, and the Codex hooks and `harnessforce login` start it without registering anything with the OS. `harnessforce status` shows whether the forwarder is running. `harnessforce otel-headers --agent codex` is retired: it exits with code 3 and asks you to run `harnessforce login` again.
- 5a31311: On a machine that logged in to Codex before the local forwarder, the first run of the new CLI (any command except `login` and `logout`, hooks included) points the Codex `[otel]` exporters at the forwarder, removes a plaintext key and the retired `otel-headers --agent codex` helper, records the Harnessforce destination in `~/.harnessforce/config.json` for the forwarder, and says so once at the next Codex session start. It changes only `[otel]`, keeps the content settings and every value that is not Harnessforce's, and registers nothing with the OS: the hooks and the helper start the forwarder. It changes nothing when Codex is not a selected agent, when `[otel]` holds only the content settings, when the destination cannot be read, or when a value that is not Harnessforce's would change.
- f188953: The npm package carries the list of attributes the Codex forwarder sends as `dist/forward-attributes.json`, so Harnessforce can check it against what the server reads. The forwarder now also sends `codex.conversation_starts` with only `event.name` and `conversation.id`, and the `model` of `codex.skill_invocation`. It no longer sends `error.message` of `codex.websocket_request`, which nothing reads.
- 7296152: `harnessforce import` now sends the work locations of a Claude Code session that moved to other branches, so that a
  session started on `main` that cut a branch midway links to that branch's pull request. It reads the `gitBranch` of
  the user and assistant lines while their `cwd` stays at or under the session's starting directory (from the first
  line outside it on, it reads none, so a branch of a repository outside that directory is never sent), leaves out a
  detached `HEAD`, keeps the 10 newest branches, pairs each with the session's repository and sends them to `POST /v1/sessions/locations` with the user ingest key after the sessions. It sends them
  on every run, so sessions imported by an earlier version get them too. Paths, commits and file names are not sent.
  Codex sessions send none, because a rollout records the branch only once.
- 0e0ad2f: `harnessforce login` asks in a terminal for what it does not yet know (`--send-content on|off`, `--mcp on|off`), and outside a terminal writes only the choices passed as flags, says what is missing and ends. Login rewrites only Harnessforce's values: a plugin turned off, `autoUpdate`, another OTLP endpoint or headers helper, and every other setting stay as they are, and login says which of its values it left to you. It shows the change of each file before writing, writes every file or none, writes nothing when a file would change outside Harnessforce's values, and leaves a file without changes untouched, so a second login changes nothing. `--dry-run` shows the change without asking for credentials or writing. Login writes settings only for the agents found on the machine, and the Codex `[mcp_servers.harnessforce]` only when the MCP server is on. On a machine that sends no content, it writes the four Claude Code `OTEL_LOG_*` as `0` and the Codex `log_user_prompt` and `log_agent_responses` as `false`.
  
  The Codex hooks and the Claude Code plugin send the session registration with `send_configuration`, written from the machine's choices. A machine that logged in before you could choose keeps sending as it did (`session_context: full` and the MCP server are recorded as its defaults), and `harnessforce status` and the next session start each show once how to choose again.
- b36f108: On macOS and Linux, the CLI reads `/etc/harnessforce/managed.json`. Its `preset` narrows the preset screen, `harnessforce login --preset` and `harnessforce config preset` to that one preset, and `harnessforce login` asks again on a machine that chose another one. Its `workspaces` (GitHub owner to Workspace id) makes repositories of that owner send to that Workspace only. A file that cannot be read is not applied, and no preset can be chosen until it is fixed. The preset screen and `harnessforce status` list what this machine sends that cannot be stopped and what never reaches Harnessforce, for the agents found on it and its OS.
- 414d52e: Move the MCP server into its own plugin, `harnessforce-mcp` (`@harnessforce/claude-code-mcp-plugin`), so that it can be turned off without the hooks and skills. `harnessforce login` enables and installs it when the MCP server is on, and the first run of the new CLI and the plugin's `SessionStart` hook enable it on a machine that had the `harnessforce` plugin on before. The marketplace now installs both plugins at the version of the release, and the release tags that marketplace.
- 414d52e: `harnessforce config set plugin-auto-update off` pins the Harnessforce plugin at once to the release of the installed version: the Claude Code marketplace gets `autoUpdate: false` and the commit of the release tag as `source.ref` (the tag name before Claude Code 2.1.324), and the Codex marketplace is added again with that tag as `--ref`. `on` removes the pin. Releases before 0.10.0 cannot be pinned, because their marketplace names no version. `harnessforce login` now writes `autoUpdate` and `source.ref` only when the entry has no `autoUpdate` boolean, so a value you set in `/plugin` stays, and `harnessforce login --plugin-version <version>` pins the machine to that release. On a pinned machine the plugin's update lines name `harnessforce login --plugin-version`, and the CLI names the plugin update when the plugin is older than the oldest version it supports, including plugins that pass no version.
- eb397cf: Add `harnessforce link`. It makes the repository of this directory (or `--repository <owner/name>`) send to a Project in one command: it opens the GitHub App page and waits for the import when the repository is not in the Workspace, lets an Owner or Admin choose, create (`--create-project`) and assign a Project, lets a Member send an assignment request to the Owners and Admins, records the link and the consent to that Project in `~/.harnessforce/config.json`, fetches the list of assigned repositories again, and prints the result of `harnessforce check`. `harnessforce link --remove` removes the link. `harnessforce status` now tells a repository the GitHub App has not imported (`not_in_workspace`) from one not assigned to a Project, shows a waiting or declined assignment request, forgets a request that is no longer waiting, names the upstream of a fork, and lists the linked repositories. A request whose assignment appears in the list is forgotten by the next command that fetches the list.
- a173c34: The record-session skill now links work to Issues with `harnessforce session start`, `candidates` and `complete`
  instead of the Harnessforce MCP tools, so it works the same whether or not the MCP server is on. It uses the MCP
  tools only on a machine that answers `organization_managed`. Add `harnessforce config get|set session-context
  none|minimal|full`. `full` (the default, and what earlier versions did) adds the whole Harnessforce introduction at
  session start, `minimal` adds the session ID, one line on whether the session is sent, and a short guide to linking
  it to an Issue, and `none` adds nothing. `harnessforce status` shows the choice, and with `none` says that Sessions
  are no longer linked to Issues automatically.
- 0c8766e: `harnessforce login` asks for a preset (metadata or team) and, when the Workspace has more than one Project, for the Projects to send. Elsewhere it needs `--preset` and `--projects`, and writes nothing without them. `--connect-only` logs in and shows the presets without writing agent settings, and the next `harnessforce login` within an hour does not log in again. `harnessforce config preset`, `config get|set agents` and `config get|set mcp` choose the same values, and `harnessforce status` shows the preset and how this machine differs from it.

### Patch Changes

- 14324e3: `harnessforce config set send-content off` no longer says that content is no longer sent from this machine. It now
  says that Claude Code stops sending content, that Codex still sends tool arguments in full and tool output up to
  2 KiB (Codex's default limit), and that Harnessforce does not store them. The introduction the hook adds to every session says
  the same about Codex telemetry. `/harnessforce:setup` and `$harnessforce:setup` no longer hide errors that other
  plugins' hooks show: setup still goes on, and tells the user that the error comes from another plugin's hook and
  not from Harnessforce.
- 95b724f: The first session after updating a machine that logged in before collection presets is sent again. While this machine
  has never fetched the list of repositories assigned to Projects, the session start and `harnessforce otel-headers` start
  fetching it in the background and wait for it up to 5 seconds after the fetch starts, instead of skipping the session
  and asking to run `harnessforce login`. A machine that cannot fetch the list (offline) waits only when a fetch starts, at
  most once every 5 minutes. A Claude Code process that started before the first list arrived starts sending once
  `harnessforce otel-headers` runs again after the list arrives. The Claude Code plugin waits up to 7 seconds for this
  decision; every other `harnessforce` call from the plugin keeps its 1-second limit.
- 95b724f: `harnessforce login --help` and `harnessforce config --help` now say that `mcp` turns the Harnessforce MCP server on
  and off for Claude Code as well as Codex. Since the MCP server became the `harnessforce-mcp` plugin, `mcp` also
  switches that plugin in Claude Code's `enabledPlugins`.
- 2255334: `harnessforce import` now sends the cache read and cache write tokens of Claude Code transcripts, and the cached input tokens of Codex rollouts, as `cache_read_tokens` and `cache_write_tokens` of the session import. Both are optional in `@harnessforce/semconv`, so a session imported before this change is still valid.
- 6eea0b9: `/harnessforce:setup` and Codex's `$harnessforce:setup` connect first with `harnessforce login --connect-only`, then show one screen with the presets, what each sends, what cannot be stopped and what never reaches Harnessforce, and ask once for a preset (and a second time for the Projects when the Workspace has more than one). They write the settings with `harnessforce login --preset`, import past sessions only with the team preset, and no longer ask whether to send content on its own. `harnessforce login --connect-only` lists the Projects to choose from when there are two or more.
- b6ca811: The setup screen, `harnessforce login` and `harnessforce status` now list the row for a Claude Code process that resumed a session in another directory among what cannot be stopped. Choosing team now also says that the MCP server connects when the agent starts, in any repository.
- 95b724f: `harnessforce status` no longer says that Codex logs, metrics, and traces are sent from a repository that is not sent
  on a machine whose Codex sends through the local forwarder. The forwarder sends only the Codex sessions the hooks
  allowed, so status shows the same answer for Codex as for Claude Code there. On a machine whose Codex `[otel]` still
  sends to Harnessforce directly, status keeps saying that Codex telemetry is sent from every repository.
- 95b724f: `harnessforce status` now shows how the Codex forwarder was started (`helper`, `login`, or the hook event) and, on Linux and macOS, how many Codex processes it serves. When the forwarder is not running it shows the last reason in `forward.log` (for example, that another process uses the port), and it shows the helper interval when `headers_helper_refresh_interval_ms` is not the one login writes.
- 95b724f: `harnessforce status` and `harnessforce config preset` no longer say that a machine updated from before collection
  presets sends nothing. Such a machine has no preset name and still sends as it did before, so both now say that it
  sends as it did before presets, with the command to choose a preset.
- Updated dependencies [2255334]
- Updated dependencies [9c9e330]
- Updated dependencies [7b0a42b]
- Updated dependencies [0ad918f]
- Updated dependencies [e763773]
  - @harnessforce/semconv@0.7.0

## 0.10.0

### Minor Changes

- 5bebad1: `harnessforce insights` takes `--agent claude_code|codex`, which limits the "Not enough data" lines and the
  before and after of previous suggestions to that agent. `sufficient` in `--json` is now an object with
  `claude_code` and `codex`, each `true` when 10 or more sessions of that agent were analyzed, and the
  "Not enough data" line is shown for each agent ("Suggestions for Claude Code need at least 10", "Suggestions
  for Codex need at least 10"). The line "Suggestions are made from Claude Code sessions only" is gone. Suggestion
  records and each element of `followups` now carry `agent`. `/harnessforce:insights` passes
  `--agent claude_code` and needs CLI 0.10.0 or later.
- 10edcd5: `harnessforce insights record` accepts Codex sessions as evidence. A proposal takes the agent of its evidence
  sessions (all of one agent), and a Codex proposal is limited to the user and repository scopes and to Codex's
  configuration: agent, command and CLAUDE.md changes, and `usage.kind=model_choice`, are rejected. Its application is
  detected with the Codex configuration collection based in `~/.codex` (not `CODEX_HOME`), its counts are sent with the Codex
  session it is attributed to, and its before and after compare Codex sessions (`compactions` for frequent compaction).

## 0.9.0

### Minor Changes

- 0447f3c: `harnessforce import` and `harnessforce insights` now read Codex rollouts compressed to `.jsonl.zst` when the Node.js running them can decompress zstd (22.15 or later, 23.8 or later on 23.x). A compressed rollout next to a plain one of the same name is skipped, as Codex does. On an older Node.js, `harnessforce import` still counts them, and the message now names the Node.js version and the versions that can read them.
- 821e4ee: Codex sessions now send their config snapshot, so the Harness inventory counts the skills, rules, hooks, MCP servers, models and permissions Codex sessions run with, like Claude Code's. `harnessforce hook session-start` and `harnessforce hook subagent-start` collect what Codex reads: `AGENTS.md` (or `AGENTS.override.md`) in `CODEX_HOME` and at the repository root, skills in `.agents/skills` and `.codex/skills`, `config.toml` and `hooks.json` of the user layer, of `/etc/codex` (with `managed_config.toml` and the hooks of `requirements.toml`) and of a trusted project, and the enabled plugins as their manifest declares them. Like Claude Code's snapshot, it holds only names and hashes: header values, environment values, arguments, URL queries and the OAuth client secret are left out of the hashes. Hooks and permissions are named after their file (`config.toml:SessionStart`, `config.toml:permissions`) so they do not merge with Claude Code's settings. No new hook is needed. The `using-harnessforce` table now says both agents send the snapshot.
- 1c72a48: `harnessforce login` no longer writes the user ingest key into the Codex `config.toml`. It writes `[otel].headers_helper = "harnessforce otel-headers --agent codex"` (the launcher path when the fixed location is used, `harnessforce.cmd` on Windows) and removes the `headers` of `exporter` and `trace_exporter`, so Codex reads the key from the keychain like Claude Code. `harnessforce otel-headers --agent codex` prints the key only when every OTLP/HTTP exporter in the `config.toml` of the current directory sends to the pinned origin, with the same exit codes as `harnessforce otel-headers`. `harnessforce logout` removes the helper. Codex 0.170.0 or later is required: `harnessforce login` prints a line when `codex --version` is older, and `harnessforce status` reports Codex older than 0.170.0. Run `harnessforce login` again to replace the key in an existing `config.toml`. The Codex `SessionStart` hook's warnings for a missing or unreadable ingest key now say that telemetry is not sent either, since Codex reads the key from the same keychain.
- 95ddaa3: `harnessforce hook session-start`, `post-tool-use` and `stop` now pick the key like the Claude Code plugin hook. When the Claude Code managed settings file (`managed-settings.json` and the `.json` files in `managed-settings.d/` not starting with `.`) has `HARNESSFORCE_INGEST_KEY` in `env`, the Codex hooks send with that Workspace key to that file's `HARNESSFORCE_ENDPOINT` without reading the keychain, and do not add `issue_identifier` or `source=cli`. A 401 with the Workspace key tells the user to contact a Workspace administrator. Without that key, the hooks keep using the user ingest key from the keychain. This lets an organization that distributes `/etc/codex/requirements.toml` register Codex sessions in the same Workspace as their telemetry.
- cba7f9d: `harnessforce insights` now analyzes Codex rollouts in `~/.codex/sessions/` as well as Claude Code sessions, and sends their analysis reports with `agent: "codex"` (without `first_prompt_id`). The rollout's instructions, agent messages, shell commands, file changes and MCP calls are read as the Claude Code elements they correspond to, so the same rules and vocabulary decide the interventions, loops and MCP servers; the listed MCP servers come from the Codex configuration (`~/.codex/config.toml` and the trusted project's `.codex/config.toml`, not `CODEX_HOME`). A rollout that is not written in the paginated history format reports its interventions, loops and MCP servers as not measured. Subagent threads are not analyzed on their own: their responses count toward the parent's `subagent_models`, and they are imported with the parent before sending. Terminal-only usage adds `compactions`; Codex sessions have `null` auto and manual counts and match `frequent_compaction` from 2 compactions. Suggestions stay Claude Code only: `sufficient` and "Not enough data" count Claude Code sessions, a line says how many Codex sessions were analyzed, `harnessforce insights record` rejects a Codex session as evidence, and `/harnessforce:insights` judges its targets from Claude Code sessions. `analyzer_version` is now 1.2.0.
- 35c8986: `harnessforce otel-headers --agent codex` now also prints `"Harnessforce-Send-Content": "on"` or `"off"`, read like `harnessforce config get send-content` (`on` when `~/.harnessforce/config.json` or its `send_content` is missing). When that file cannot be read, is not a JSON object, or `send_content` is not a boolean, the header is `off` and the key is still printed with exit 0, since Codex stops sending all telemetry while the helper fails. Codex sends tool arguments and output regardless of `log_user_prompt` and `log_agent_responses`, so Harnessforce does not store content from a request whose header is `off`. `harnessforce otel-headers` for Claude Code is unchanged.
- 15d7a4f: Codex subagents are no longer dropped. A Codex subagent runs in its own thread, which Codex never starts with `SessionStart`, so Harnessforce could not tell which project its telemetry belonged to and discarded it. `harnessforce login` now adds a `SubagentStart` hook (`harnessforce hook subagent-start`, asynchronous) to Codex's `config.toml`: it registers the subagent's thread as its own session with the repository, branch and commit of the working directory, so the subagent's work is kept and linked to the same pull request and Issue as the parent session. It prints nothing, because Codex adds its output to the subagent's context. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table gains a `SubagentStart` row.
- 91512c6: `harnessforce login` now also writes `[otel].trace_exporter` to the Codex `config.toml`, sending Codex traces to the ingest endpoint's `/v1/traces` with the same key, so Codex turns appear in Tracing like Claude Code's. `harnessforce logout` removes it. Run `harnessforce login` again to add it to an existing `config.toml`.
- 72cde2e: Codex no longer loses a session's registration when its `SessionStart` hook fails or times out. `harnessforce login` adds a `UserPromptSubmit` hook (`harnessforce hook user-prompt-submit`, asynchronous) to Codex's `config.toml`: on the first prompt of a session, it resends the registration `SessionStart` saved when that send failed, or registers the session from the prompt's working directory when `SessionStart` saved nothing. It sends nothing when `SessionStart` already registered the session. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table now describes the `UserPromptSubmit` row for both agents.

### Patch Changes

- 9afe7cd: `harnessforce login` now writes the Codex `PostToolUse` hook with `matcher = "^(apply_patch|Bash)$"` and replaces the `^apply_patch$` matcher an earlier login wrote (a matcher you changed is kept). `harnessforce hook post-tool-use` records the working tree of the absolute path a `Bash` command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start, whatever its exit code; not on Windows), so work done only through shell commands in a worktree links to its pull request. Only that path is read; the rest of the command is neither recorded nor sent. `harnessforce hook session-start` now registers a Codex session whose `source` is `fork`, since a forked session has a new session ID. Run `harnessforce login` again and trust the changed hook in `/hooks`; until you do, Codex runs neither `apply_patch` nor `Bash` through it.
- 0b4458f: `harnessforce hook post-tool-use` now also records the working tree of the directory a Codex `Bash` command ran in. Codex runs each command in its own working directory (the `workdir` argument), which does not appear in the command text and does not change the session's directory, so work done there, such as `git commit` in a worktree, now links to its pull request, as Claude Code's `CwdChanged` does. Only the repository and branch are sent, never the path.
- 1dd5727: `harnessforce login` now writes the Codex OTLP endpoint with the logs path (`<ingest>/v1/logs`). Codex uses the endpoint as the full logs URL, so the base URL written before sent every Codex log to the ingest root, where it was rejected and no Codex session reached Harnessforce. Run `harnessforce login` again to fix an existing `config.toml`.
- 3b58c2e: After writing the Codex configuration, `harnessforce login` now shows how to pin the Harnessforce plugin for Codex: run `codex plugin marketplace remove harnessforce-agent`, then `codex plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@<version>` with the version `codex plugin list` shows. In our check, Codex 0.172.0 reinstalled the plugin at startup after the marketplace changed. The line comes after the plugin install line, and the MCP login line now follows both.
- 14ab958: Codex can now install the Harnessforce plugin for its skills, so a Codex agent records sessions on Issues with `record-session` as Claude Code does. Run `codex plugin marketplace add lambda-script/harnessforce-agent` and `codex plugin add harnessforce@harnessforce-agent`. The plugin's new `.codex-plugin/plugin.json` gives Codex `record-session`, `using-harnessforce` and `diagram` only: Codex no longer loads the Claude Code hooks, the MCP server whose URL it cannot expand, or the commands (Codex keeps its hooks and MCP server from `harnessforce login`). `harnessforce login` shows the two commands after writing the Codex configuration, and `record-session` tells a Codex user how to fix a hook that is not running.
- 6e25761: `harnessforce run --issue <id> -- codex` now starts Codex with `--no-daemon`, so the Codex `SessionStart` hook receives `HARNESSFORCE_ISSUE` even when Codex's shared background server is already running, and it no longer sets `OTEL_BLRP_SCHEDULE_DELAY=60000`: Codex waits at most 500 ms to send at exit, so a one-minute interval lost short sessions entirely. The Codex hook no longer warns that Codex sends every second.
- ced6afb: The Claude Code plugin's work location hook now also runs on `PostToolUse` of `Bash` (`matcher` `^(Write|Edit|Bash)$`) and records the working tree of the absolute path a command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start; not on Windows), so work a session or its subagents do only through shell commands in a worktree links to its pull request. Only commands that succeeded are observed, since a failed one runs `PostToolUseFailure`. Only that path is read; the rest of the command is neither recorded nor sent. The `using-harnessforce` text that both the plugin and `harnessforce` add to the context now lists `Bash` among the tools after which the working tree is noted.

## 0.8.0

### Minor Changes

- 2c7c440: Keep the hooks and Claude Code's `otelHeadersHelper` working after switching Node.js versions. The CLI keeps a launcher in a fixed location (`~/.local/share/harnessforce/bin`, or `%LOCALAPPDATA%\harnessforce\bin` on Windows), `harnessforce login` writes its absolute path into `otelHeadersHelper` and the Codex hooks, and the plugin hooks fall back to it when `harnessforce` is not on `PATH`. The plugin now warns at session start when it cannot find the CLI or when Claude Code cannot run `otelHeadersHelper`, and `harnessforce status` shows the CLI the hooks use and rewrites an `otelHeadersHelper` that names `harnessforce` to the launcher.

### Patch Changes

- 3dde9c0: Point the npm package homepage and the README link at https://harnessforce.dev.
- Updated dependencies [3dde9c0]
  - @harnessforce/semconv@0.6.1

## 0.7.4

### Patch Changes

- Updated dependencies [f264c11]
  - @harnessforce/semconv@0.6.0

## 0.7.3

### Patch Changes

- 0e7edb2: `harnessforce login` now ends by pointing at the page that assigns repositories to a project while the Workspace has none assigned, instead of suggesting `harnessforce import`, which imports nothing until a repository is assigned.
- eb5b69d: When `start_session` returns `forbidden` or `conflict` (this session belongs to another user), the record-session skill now tells the user why the work cannot be linked and continues without calling `start_session` again, calling `complete_session`, or guessing another session ID, for an Issue the user named as well as one picked from the candidates. A `forbidden` or `conflict` from `complete_session` is reported and not retried. The injected introduction lists this as a Red Flag.

## 0.7.2

### Patch Changes

- 6e76b3c: A machine that never chose whether to send content now sends it. When `~/.harnessforce/config.json` is missing or has no `send_content` key, `harnessforce login` writes the content variables as `1` for the categories the Workspace stores, and `harnessforce config get send-content` prints `on`. Run `harnessforce config set send-content off` to stop; `harnessforce login` keeps that choice. A file that cannot be read, is not a JSON object, or has a `send_content` that is not a boolean still means off. The message after content is turned on now ends with how to stop, and `harnessforce login` adds the managed settings line when the organization's managed settings also set the content variables. The plugin's setup, help and injected introduction say that content is sent by default.

## 0.7.1

### Patch Changes

- 8b233a2: `harnessforce otel-headers` now checks the destination before it prints the Workspace key from the managed settings file, as it already did for the user key. It prints the key only when every destination in its environment (`HARNESSFORCE_ENDPOINT` and the `OTEL_EXPORTER_OTLP_*ENDPOINT` variables) has an origin that the managed settings file itself sets, and otherwise exits with code 4 without falling back to the user key. Before Claude Code v2.1.282, a repository's settings could set an OpenTelemetry endpoint that the managed settings file did not, and the Workspace key was sent there. An organization that sends telemetry to its own collector keeps working when the managed settings file sets that collector's endpoint.
- 02b22d4: `harnessforce status` no longer prints terminal control characters or characters that change the text direction from the Workspace name and the setup step links, and `harnessforce run` drops the direction characters from issue titles too. Collecting the configuration now stops reading a file after 1 MiB even when the file reports a size of 0, so a repository that links `CLAUDE.md` to a Linux `/proc` file can no longer make `harnessforce run` or the hooks read without end. The diagram skill's render script no longer starts mermaid-cli on Windows, as its compatibility line already said.

## 0.7.0

### Minor Changes

- f66fbd3: The CLI commands now use the common names. `harnessforce init` is `harnessforce login`, and `harnessforce tune` is `harnessforce insights` (`--report-only` is `--quiet`, `--print-schedule` is `insights schedule`, `--purge` is `insights clear`, and `tune record` is `insights record`). It keeps its files in `~/.harnessforce/insights/` and reads `insights.send_report`; the old `tune` files and setting are not read. The old names are removed. `harnessforce logout` revokes this machine's ingest key and login and removes the settings `login` wrote. Whether this machine sends prompts and responses is now `harnessforce config set send-content on|off` instead of `login --send-content`, and logging in again keeps that choice. `harnessforce login` says what it waits for and how to cancel before opening the browser, exits 130 on Ctrl+C, and ends with the next command to run. Not being logged in and a changed destination now have their own messages. `/harnessforce:tune` is `/harnessforce:insights`, and the plugin needs CLI 0.7.0.
- a869991: `harnessforce` now answers a bad argument with what is wrong and the usage of that command, and exits 2 (`otel-headers` and `hook` still exit 1). An unknown command suggests the closest one (`harnessforce stauts` → `Did you mean "status"?`), and `harnessforce` with no command prints the overview help. `harnessforce --help` lists the commands your agents run (`otel-headers`, `hook`, `insights record`) apart from yours. `harnessforce top --once` no longer prints the key hints of the live view. `harnessforce status` names each of `claude` and `codex` that is older than the oldest version the Harnessforce hooks support, and `--json` adds `outdated_agents`. `/harnessforce:status` now shows the connection status from `harnessforce status` before the sessions on this machine, and `/harnessforce:run` is removed: `/harnessforce:help` explains running `harnessforce run` in a terminal.

### Patch Changes

- c1c8b21: The introduction that the Harnessforce hook adds to every Claude Code and Codex session now tells the agent which Harnessforce skill to use for which request (including the `diagram` skill), lists every hook with what it sends (it had left out the usage summary sent at session end), says that Codex telemetry carries tool arguments and results, and names more of the mistakes to stop at.

## 0.6.1

### Patch Changes

- 6a297bd: Name the session and the Workspace in the messages people see. `harnessforce status` and `/harnessforce:setup` title step 5 "Wait for your first session", the hooks say "The Workspace's ingest key has been revoked" for a revoked Workspace key, and `harnessforce init --help` says that the Codex `config.toml` holds the user ingest key in plain text.

## 0.6.0

### Minor Changes

- f101fc9: The Codex `SessionStart` hook now warns "Codex is sending telemetry to Harnessforce every second. Start Codex with `harnessforce run -- codex` to send it every minute" when the `[otel]` exporter in Codex's `config.toml` sends to Harnessforce and `OTEL_BLRP_SCHEDULE_DELAY` is missing or not an integer of at least 60000, that is, when Codex was started without `harnessforce run`. Registration is still sent. The `Stop` hooks of Codex and Claude Code no longer read the ingest key (Claude Code starts `harnessforce otel-headers` for it) in a turn whose repository and branch pairs are the ones already sent.
- 1d367ab: Harnessforce calls the record of an agent's work on an Issue a Session, and the agent's own session ID the agent session ID.
  
  - The session registration, session import, session work location, config snapshot, analysis report and session usage summary schemas name the agent's session ID `agent_session_id` instead of `session_id`. The ingest event uses the event types `session.started` and `session.completed` and the entity type `session` instead of `run.started`, `run.completed` and `run`.
  - The SessionStart hooks add `harnessforce agent_session_id: <agent_session_id>` to the context instead of `harnessforce session_id: <session_id>`.
  - The `record-run` skill is now `record-session`. It registers the Session with the MCP tool `start_session` (input `agent_session_id`) and closes it with `complete_session` (input `session_id`), which replace `start_run` and `complete_run`.
  - `harnessforce tune --json` writes `agent_session_id` for each analyzed session, and `harnessforce tune record` takes `evidence_agent_session_ids` and writes `attributed_agent_session_id`. `harnessforce top --json` writes `agent_session_id`.
  - `/harnessforce:setup` says "Your first session arrived." when step 5 is done.

### Patch Changes

- Updated dependencies [1d367ab]
  - @harnessforce/semconv@0.5.0

## 0.5.0

### Minor Changes

- 648b256: `harnessforce init` now writes `OTEL_LOGS_EXPORT_INTERVAL`, `OTEL_TRACES_EXPORT_INTERVAL` and `OTEL_METRIC_EXPORT_INTERVAL` as `60000` in the Claude Code user settings, replacing values already there, so Claude Code sends logs and traces once a minute instead of every 5 seconds. Events reach Harnessforce up to a minute later. What is not sent within the exit wait (2 seconds for Claude Code, 500 ms for Codex) can be lost, and so can the last minute when the agent stops without exiting normally. `harnessforce run -- codex` now sets `OTEL_BLRP_SCHEDULE_DELAY=60000` for Codex, replacing the shell's value, so Codex sends logs once a minute instead of every second. A Codex started without `harnessforce run` keeps its default or the shell's value. Codex's `config.toml` is not changed, because it has no key for the interval.

### Patch Changes

- 90bd73a: The `harnessforce import` and `harnessforce tune` help and the README now say that only sessions of repositories assigned to a project are sent, instead of "connected repositories".
- 847ea81: `harnessforce import` now says that sessions were not imported because their repository is not assigned to a project, since Harnessforce stores only sessions of repositories that are connected to the GitHub App and assigned to a project. When nothing was imported for that reason, it asks you to connect the repository to the GitHub App and assign it to a project.
- 9a23ee7: `harnessforce init` now repairs the Claude Code status line left by the retired `harnessforce usage-limits` command. When the user settings' `statusLine.command` starts with `harnessforce usage-limits`, it backs up the settings file (mode 0600), restores the status line recorded in `~/.harnessforce/usage-limits.json`, or removes it when nothing was recorded, and prints one line saying what it did. It then removes the leftover `usage-limits.json` and `usage-limits-state.json`. Other status lines are not touched.
- 57ce086: `harnessforce init` now prints the line about the repaired Claude Code status line, and removes the leftover `usage-limits.json` and `usage-limits-state.json`, as soon as the user settings are written. Before, a failure to write the Codex `config.toml` hid the line and kept the files, even though the status line had already been changed.
- 096da9e: `harnessforce status` now says whether the repository of the current directory is assigned to a project, and the `harnessforce tune` messages about which sessions are not sent now name the repositories assigned to a project, instead of "connected". The `/harnessforce:setup` command tells you to connect the repository to the GitHub App and assign it to a project when its sessions were not imported.
- Updated dependencies [343f205]
  - @harnessforce/semconv@0.4.0

## 0.4.1

### Patch Changes

- ce6ad39: Hooks and `harnessforce otel-headers` no longer ask a locked Secret Service for an unlock. On KDE, those requests piled up behind an unanswered KWallet window and kept the unlock window of `harnessforce init` from appearing. While `harnessforce init` waits for KWallet, it now says which window asks for the password and what to do when none appears.
- c8ccda0: `/harnessforce:setup` can now be started by the agent when you ask it to set up Harnessforce, ends only with the defined last lines (including where it stopped), shows the remaining workspace steps from `harnessforce status --json`, keeps going when the import fails, explains an `EACCES` npm install failure, updates an unsupported CLI, and asks Codex users to trust the `SessionStart`, `PostToolUse` and `Stop` hooks in `/hooks`. The `record-run` skill no longer passes the repository, branch or commit to `start_run`, and offers once to link committing work without an Issue to an existing Issue. `harnessforce otel-headers --help` lists the exit codes 3, 4, 5 and 1, and `harnessforce import --help` says that only Codex sessions send the commit.

## 0.4.0

### Minor Changes

- feb73ac: Add `harnessforce status [--json]`, which shows the connected Workspace, your role, the setup steps that remain with their URLs, and whether the `origin` repository of the current directory is connected to the GitHub App. It only reads, and the remote URL is compared on this machine and never sent. Add `harnessforce tune --report-only [--all]`, which analyzes and sends without writing to stdout, and `harnessforce tune --print-schedule`, which prints a cron line that runs it every Monday at 9:00 local time. Harnessforce never registers the line itself.

## 0.3.0

### Minor Changes

- 8b348fd: Redirect the browser to the Harnessforce completion screen after `harnessforce init`. The loopback holds its response until the result is known, then answers with a 303 to `/cli/connected` with a fixed status. The code, the state, and the error description are never put in the URL.
- 576af6c: `harnessforce init` now reads the Workspace's content settings (`content`) from the credentials response and writes the four Claude Code content variables (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT`) as `1` for the categories you send with `--send-content` and the Workspace stores, and as an explicit `0` otherwise. It writes Codex's `log_user_prompt` and `log_agent_responses` the same way. It prints which categories are on, who can read them and the retention days. `/harnessforce:setup` now offers to send content with "send" selected by default.
- a8d81f3: Link runs to the pull requests of the branches a session moves to. The Claude Code plugin hooks (`CwdChanged`, `Stop`, and `PostToolUse` for `Write` and `Edit`) and the Codex hooks (`harnessforce hook post-tool-use` for `apply_patch` and `harnessforce hook stop`) record the repository and branch of each Git working tree the session works in, and send them to `/v1/sessions/locations` at the end of a turn in which they changed. Only the agent, the session ID and up to 10 pairs of repository and branch are sent, never paths, commits, file names or the content of edits. `harnessforce init` now writes the two Codex hooks too; run it again and trust the hooks in `/hooks`. `@harnessforce/semconv` adds the `session-work-location` schema.

### Patch Changes

- 8e23e58: When the workspace has reached its ingest key limit, `harnessforce init` now tells owners and admins to ask members to revoke unused keys in My ingest keys on their account page. The workspace settings no longer list every key.
- 8b348fd: `harnessforce init` no longer ends the login when its loopback receives a callback without the expected `state`, which another local process or a web page can send. That request is sent to the failure screen, and the loopback keeps waiting for the real callback until the timeout. A request the loopback cannot parse, such as `GET //`, now gets a 400 response instead of stopping the CLI.
- Updated dependencies [1387922]
- Updated dependencies [a8d81f3]
  - @harnessforce/semconv@0.3.0

## 0.2.0

### Minor Changes

- f440693: Declare the client version on requests to Harnessforce and act on the update status the server returns. A newer version, an upcoming deadline after a security fix, or an unsupported version is shown in one line with the command to update. While a version is unsupported, the CLI and the hooks stop sending to Harnessforce without stopping the agent session, and check again without credentials after 24 hours. `harnessforce init` turns on automatic updates for the Harnessforce plugin marketplace in Claude Code; `harnessforce init --no-plugin-auto-update` turns them off.
- a037024: Make all user-facing text English only: the CLI output, the hook warnings, the loopback page, and the plugin commands, skills, and docs. The consent text of `harnessforce usage-limits on` no longer switches to Japanese by locale.
- 7506e88: Follow the retirement of Plan, Decision, Definition of Done, native Issue creation and usage limits in Harnessforce. The `record-run` skill only starts and completes a Run, and no longer calls `record_plan`, `record_action`, `record_definition_of_done_items` or `create_issue`. `harnessforce usage-limits` and `/harnessforce:usage-limits` are removed, and `/harnessforce:setup` no longer offers to share usage limits. `@harnessforce/semconv` drops the `hf.cycle.id` attribute. If you ran `harnessforce usage-limits on` earlier, restore the `statusLine` in your Claude Code user settings by hand.
- 67f9a81: `harnessforce --help` now lists every command with a one-line description, and `harnessforce <command> --help` explains when to use it, what it does, what it sends and does not send, its exit codes, and examples.
- 3079a53: When telemetry cannot be sent, the session now says why in one line at its start, with the fix: no ingest key in the keychain, a keychain that could not be read, a destination that differs from the one `harnessforce init` saved, or missing Claude Code telemetry settings. Codex shows its warnings in its UI through `systemMessage` instead of plain text. `harnessforce otel-headers` exits 3 when there is no key and 4 when it withholds the key, and on Linux moves a key kept in the kernel keyring to an unlocked Secret Service so a reboot no longer loses it.

### Patch Changes

- d51b667: `harnessforce init --url` no longer appears in the usual `--help` output, because customers only connect to the default Harnessforce service. The option still works when given. When `init` connects somewhere other than the default, it now prints the destination so you can notice it.
- 337b7e6: `harnessforce import` now says why sessions were not imported: it counts them as already sent, outside the import window, outside a git repository, or in a repository not connected to the Workspace, and asks you to connect the repository with the GitHub App when that left nothing to import.
- 33bcd76: Leave the values that can carry credentials out of the hook and MCP server hashes in the config snapshot: `env` and `headers` values, `args`, and the userinfo, query and fragment of URLs. `harnessforce tune record` hashes hook and MCP server proposals the same way. Hook and MCP server versions change once after the update.
- 658c8f1: `harnessforce tune` now restarts without the TLS and proxy runtime variables (`NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_OPTIONS`, `HTTPS_PROXY`, and the others) before it sends analysis results, as the other commands that send keys or tokens already do. `harnessforce tune` also writes MCP server names and model names to the terminal as printable ASCII only: the text output shows other characters as `\u{..}`, and `--json` and `--show-report` write them as JSON `\u` escapes, so the values parse the same.
- Updated dependencies [7506e88]
  - @harnessforce/semconv@0.2.0

## 0.1.1

### Patch Changes

- 9fec25a: `harnessforce init` on Linux now saves to the kernel keyring when the Secret Service cannot be used (for example over SSH or with a locked KWallet), waits at most 60 seconds for an unlock prompt, and names both stores when neither works.
