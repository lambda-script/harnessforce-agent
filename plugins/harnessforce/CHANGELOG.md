# @harnessforce/claude-code-plugin

## 0.17.0

### Minor Changes

- 363dbc1: Record Antigravity sessions: the plugin ships a native Antigravity `hooks.json` that registers each session as
  `antigravity` under its `rootConversationId`, sends the work locations and commits and the counts of subagents and
  MCP calls, and injects the session context. It never reads the last prompt.
- efe2dab: Each Claude Code turn now carries how much of your usage limits you have used and when each limit resets. `harnessforce login` wraps your Claude Code status line to read them, without changing what it shows; `harnessforce login --usage-limits off` leaves the limits out.
- 22f51f9: Claude Code cloud sessions now send what the configuration of their key allows. With a `team` configuration the
  hooks send the config snapshot, including the plugins the session takes from your claude.ai account, and the
  usage summary of skills, subagents and MCP servers at the end of each turn. When the CLI is missing, the session
  start installs `@harnessforce/cli` in the background without waiting for it, and says in one line if it could not.
- edc7702: Record sessions of the Grok Build terminal UI as `grok_build`. The plugin's hooks read Grok Build's input, and
  `harnessforce allow` accepts `--agent grok_build`, which follows what you chose for Claude Code. The hooks in
  `hooks.json` are now in shell form (`node "…/harnessforce-hook.cjs" <event>`), because Grok Build ignores `args`.
- d90f203: The Claude Code plugin counts the turns that ended on a rate limit and sends the number with the session usage
  summary (`limit_hits`). Only the count is sent, never the error text. Sessions without a screen (`claude -p`, the Agent SDK) send no number. When the server does not accept the count yet, the rest of the summary is still sent.
- f5ded63: At session start, build the rules of the repository in the background with your own agent when its rules or tool settings changed, and send them with the config snapshot. This uses your agent's usage allowance once per change; `harnessforce config set repository-rules off` stops it. Needs CLI 0.18.0.
- afe239f: The Claude Code and Codex hooks send when the agent starts and stops waiting for you (a permission prompt, or the end of a
  turn) to `/v1/sessions/waits`, so Harnessforce can show which session is waiting. Only the agent, the session ID, the kind,
  start or end, the time and, for a permission, the tool name are sent. With Codex, run `harnessforce login` again and trust
  the new hooks in `/hooks`.

### Patch Changes

- e063388: Add the Antigravity manifest (`.antigravity-plugin/plugin.json`) and its logo to the plugin.
- c2eef35: A Claude Code cloud session whose environment holds a Workspace key now sends its model, tokens and tool calls at
  the end of each turn. Before, the ingest refused them with HTTP 403, so the session was missing from Harnessforce.
- 9e0e189: In a Claude Code cloud session, the end of a turn now waits up to 5 seconds, not 2, to send the session's tokens and model, so a slow answer no longer drops them.
- 5a07dee: Declare the hosts the plugin reaches in `network.hosts` of `plugin.json`, so `claude plugin validate --strict` and a marketplace review no longer read the hooks and skills as sending to undeclared hosts.
- f6a4748: The plugin meets more rules of the Claude plugin directory. It now needs Claude Code 2.1.139 or later, because its
  hooks start `node` with `args`. A permission wait is now seen through the `Notification` hook, so a permission
  prompt you answer within about 6 seconds is neither sent as a wait nor counted in `permission_requests`. The Grok
  Build terminal UI reads its hooks from `.grok-plugin/plugin.json`.
- 036d7db: A short `claude -p` or Agent SDK run now keeps its tokens and cost even when sending is slow: the run waits up to
  about 3.6 seconds longer at exit than before. Run `harnessforce login` again to get the longer wait.
- 61b3b0b: Point the agent to `search_artifacts`, `get_metric_catalog` and `get_metric_series` for questions about merged pull
  requests and the trend of cost and other metrics, in the session context and when it blocks a command that counts past
  work.
- 87264a2: Add a PNG listing icon at `.claude-plugin/icon.png` to the harnessforce and harnessforce-mcp plugins.
- 9e0e189: In a Claude Code cloud session, `record-session` records an Issue with the Harnessforce connector's MCP tools instead of asking to install the CLI.

## 0.16.0

### Minor Changes

- 2465b60: Claude Code cloud sessions now appear in Harnessforce: at the end of each turn the hooks send the tokens and models of the conversation record, as `harnessforce import` does, so the session is listed with its cost. They are also recorded in the Harnessforce environment that `HARNESSFORCE_URL` in the cloud environment names, such as staging, instead of always in production. A registration that misses the time limit right after the VM starts no longer points at the network secret. When the hooks cannot send a cloud session, the one-line warning is now also in the session's context, because a cloud session does not show the session start's warning on screen. The `harnessforce-mcp` README says how to read another environment from a cloud session.

## 0.15.0

### Minor Changes

- d82cea3: Record Claude Code cloud sessions (`claude --cloud`, claude.ai/code, routines) without installing the CLI in the VM.
  When `CLAUDE_CODE_REMOTE=true`, the hooks read no key, send without `Authorization` to the build's ingest through
  the environment's proxy and CA, so the network secret of the environment authenticates them, and send only what
  the metadata preset sends. Without the network secret, the first hook that gets 401 shows one line and the session
  goes on. Sessions on a machine send as before.
- 180ed31: Claude Code now installs the `harnessforce` and `harnessforce-mcp` plugins from the folders `distribution/harnessforce` and `distribution/harnessforce-mcp` of the repository, at the tag of the release, instead of from npm. The folders hold the same build that npm has, so a machine that installed the plugins from npm keeps its sessions sent after the update. Codex still installs them from npm.
  
  The plugins are shown as "Harnessforce Observability" (`harnessforce`) and "Harnessforce" (`harnessforce-mcp`). Their identifiers do not change.
  
  The `harnessforce` plugin takes an optional ingest key in its settings (`ingest_key`, kept in the OS keychain, and `ingest_endpoint`), for machines without `harnessforce login` such as cloud sessions. The hooks use a Workspace key from managed settings first, then this key, then the key of `harnessforce login`. A value that a repository's `.claude/settings.json` or `.claude/settings.local.json` also writes in `env` is ignored.

### Patch Changes

- 384a409: Register the session and send work locations when `harnessforce` on `PATH` is a version manager's shim that cannot start the CLI, such as mise's `No version is set for shim: harnessforce`. When the `harnessforce` found on `PATH` is not a Node.js script and fails to start or ends with an exit code other than 0, 3, 4, 5 or 6, the hooks run the CLI that `cli.json` in the CLI's fixed location points at once, with the same arguments, and use that result.

## 0.14.0

### Minor Changes

- 741d280: A `PreToolUse` hook for `Bash` in the Claude Code plugin and in Codex (`harnessforce hook pre-tool-use`, written to `config.toml` by `harnessforce login`) now blocks a command that counts past work itself, and names the Harnessforce MCP tools to use instead (`aggregate_sessions`, `list_sessions`, `search_logs`, `list_evaluations`), how to connect the MCP server, and that a value Harnessforce does not have is reported, not counted. It blocks `gh pr list` and `gh search prs` that take 100 or more pull requests including merged ones with `mergedAt`, `createdAt` or `closedAt`, and a bulk read of `~/.claude/projects` or `~/.codex/sessions` that counts the records. It does not read inside scripts or `bash -c`, `gh api`, or the same data taken in several smaller calls. The hook sends nothing. Set `HARNESSFORCE_SELF_COUNT_GUARD=off` in the environment of the agent to turn it off.
  
  The `SessionStart` context now says in one line, when the Harnessforce MCP server is set up but cannot be used, that the agent should ask the user to connect it in its first reply (`/mcp` in Claude Code, `codex mcp login harnessforce` in Codex) and not count past work itself in the meantime. Claude Code reads the state with `claude mcp get`, Codex with `codex mcp list --json`; when the state cannot be read, nothing is added.

### Patch Changes

- 7288307: The text the SessionStart hook injects in Claude Code and Codex now sends questions about how the work of the team and its agents runs (how many pull requests merge and how fast, token and CI cost, failure rates, their trend) to the Harnessforce MCP tools before the agent counts with `gh`, Git, or files, also when the question is in another language, a hunch, or a goal to reach. The agent names the values Harnessforce does not return before it counts them another way. A session whose Harnessforce MCP server offers only the sign-in tool is told how to connect, like a session without the server.
- dfb5a9b: `harnessforce status` and the SessionStart warning of the Claude Code plugin and the Codex hook now say in one line when they run on a Node.js with unfixed security issues (before 22.24.0, 24.24.0 or 26.15.1, or a major that is no longer maintained, such as 18 and 20), and name the version to update to. Nothing stops: sessions are still registered. The `engines` of `@harnessforce/cli` now allow only the fixed lines (`^22.24.0 || ^24.24.0 || >=26.15.1`). Node.js 26.15.0 and earlier 26.x contain CVE-2026-143945, a memory corruption in V8's `JSON.parse` that the CLI and the hooks call on input from the agent and the server.

## 0.13.1

### Patch Changes

- 3493b63: `harnessforce status` now says in one line what this machine sends from the current repository, where, and why, and prints it with exit code 0 even when you are not logged in or the keychain cannot be read (`--json` still exits 1 there). On a machine that sends nothing because no preset is chosen, `harnessforce config get send-content` now prints `off` instead of `on`. What is sent has not changed.

## 0.13.0

### Minor Changes

- d288dc3: `/harnessforce:insights` and `$harnessforce:propose-improvements` suggest how to fix a hook that keeps stopping tool calls by mistake (Claude Code only) and tools that keep failing. This needs a CLI that counts them; an older CLI shows them as not measured.
- 5901aa8: The agent now answers questions about past work (who did what, cost, failures, stops, quality) from the Harnessforce MCP tools, and tells you once how to turn the MCP server on when it is off. In Claude Code it can also start `/harnessforce:insights` when you ask in words to look back on your sessions.

### Patch Changes

- d1ce7df: Setup says how to log in to the Harnessforce MCP server in Claude Code and Codex, or how to turn it on when it is off. The `harnessforce-mcp` README says how to read another Project, and how to read several Projects in one session.
- 90ed1de: The plugin's setup, status and import now ask for CLI 0.13.0 or later. They asked for 0.12.0, which was never published to npm, so a terminal on CLI 0.11.0 was told to update to a version it could not install.

## 0.12.0

### Minor Changes

- b113dda: The Claude Code and Codex hooks now read the Git reflog of each working tree the session worked in, when they note it and at the end of every turn, and record the SHAs of the commits the session made there (commit, amend, cherry-pick, the end of a rebase). Commit messages and authors are never read. Working tree paths are kept only in the session's file on this machine.
  
  At the end of a turn, the work locations and commits of each repository go to the Workspace that repository is decided for, with that Workspace's key. A Workspace other than the one the session is counted in first gets a registration of the session in that repository, and then only its work locations and commits: no cost, tokens, prompts, configuration or names of the other repositories. A session started outside a Git repository is registered in the first consented repository it works in, and that repository's Project becomes where it is counted. Work in a repository this machine cannot send yet is held for 7 days with the start, and sent once the repository can be sent.
  
  The Claude Code plugin hands the session's file to the new `harnessforce allow --work-state` and needs CLI 0.12.0 or later. With a Workspace key from managed settings, the plugin still sends everything noted to that Workspace itself.

## 0.11.0

### Minor Changes

- 232beac: The diagram skill draws every diagram type in the Harnessforce theme, light and dark: the app's design tokens as mermaid theme variables, and CSS that finishes each type (rounded boxes, 1 px frames, no shadows; ER keys in a mono column; state start and end marks; sequence arrowheads and step numbers; Gantt stages colored by ids such as `ag1` and `wr2`, and planned bars apart from active ones). A diagram without a `theme` gets it; one that names a stock theme such as `neutral`, in its frontmatter or an `%%{init}%%` directive, keeps that theme, and a diagram's own theme variables keep what mermaid derives from them. `render.mjs --portable` writes the theme into the frontmatter without `var()`, so the block looks the same on mermaid.live and GitHub. The dark render swaps the theme's palette and, for diagrams delivered before, the earlier one.

### Patch Changes

- 498a29e: Say what the implementation does after `send-content off`: Codex still emits tool arguments and output, and the local forwarder removes them before sending. Setup now also shows how to install a chosen CLI version instead of `@latest`.
- 7769b2a: Each agent config directory can have its own preset. `harnessforce login --agent claude_code|codex --config-dir <path> --preset metadata|team` writes that agent's settings into the directory (its `CLAUDE_CONFIG_DIR` or `CODEX_HOME`) and records the preset for it in `~/.harnessforce/config.json` under `scopes`. Sessions whose `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is that directory follow it: the hooks, the Claude Code helper, the session registration's send configuration, `harnessforce import` and the Codex forwarder (including its `Harnessforce-Send-Content` header) decide with it. The Claude Code plugin also narrows the session context it injects when the CLI gives no answer. A directory's preset only narrows this machine's choices (content off, `harnessforce link` required, less session context), never widens them, so a repository that changes the environment cannot reach more than the machine allows. `--agent` alone configures only that agent; it refuses the flags that change this machine's choices, and a later `--config-dir` login without `--preset` keeps the directory's preset. `harnessforce insights` now reads the Codex rollouts of `~/.codex` and of every `CODEX_HOME` the Codex hooks recorded, judges each session with its directory's preset, and takes `--codex-home <absolute path>` to read one `CODEX_HOME` only.
- 32dfbb0: Point every way to turn the MCP server on or off at `harnessforce config set mcp on|off` (and `harnessforce login --mcp`): the help, the READMEs and the message shown when the plugin cannot be installed, which names `claude plugin install` only as a last resort.
  
  `harnessforce status` now shows the `mcp` choice, and says when the harnessforce-mcp plugin was disabled in `/plugin` while `mcp` is on, or enabled while `mcp` is off and the next login would remove it (a plain `harnessforce login` no longer turns it back on, and removes the entry instead of writing `false` when `mcp` is off). `harnessforce login --mcp on` or `--preset` turns a disabled entry back on, which also repairs the `false` that `@harnessforce/cli` 0.10.0 and 0.11.0 wrote when `mcp` was off.
- 76cfdff: Setup no longer stops at, or hides, the errors that other plugins' hooks show. It shows each such error as it appeared, names the plugin and the hook that raised it, and says that it is not a failure of Harnessforce setup.

## 0.10.0

### Minor Changes

- 1675486: Send only from repositories this machine is allowed to send. The CLI keeps a copy of the repositories assigned to Projects, decides per repository which Workspace a session goes to, and the hooks, `harnessforce otel-headers`, `harnessforce run`, `harnessforce import`, and `harnessforce insights` follow the same decision. Adds `harnessforce check`, `harnessforce allow` (called by the hooks), and `harnessforce config` for `require-link`, `omit-config-and-usage`, `include-project`, and `exclude-repository`. `harnessforce status` shows what this machine sends from the current directory.
- 0e0ad2f: `harnessforce login` asks in a terminal for what it does not yet know (`--send-content on|off`, `--mcp on|off`), and outside a terminal writes only the choices passed as flags, says what is missing and ends. Login rewrites only Harnessforce's values: a plugin turned off, `autoUpdate`, another OTLP endpoint or headers helper, and every other setting stay as they are, and login says which of its values it left to you. It shows the change of each file before writing, writes every file or none, writes nothing when a file would change outside Harnessforce's values, and leaves a file without changes untouched, so a second login changes nothing. `--dry-run` shows the change without asking for credentials or writing. Login writes settings only for the agents found on the machine, and the Codex `[mcp_servers.harnessforce]` only when the MCP server is on. On a machine that sends no content, it writes the four Claude Code `OTEL_LOG_*` as `0` and the Codex `log_user_prompt` and `log_agent_responses` as `false`.
  
  The Codex hooks and the Claude Code plugin send the session registration with `send_configuration`, written from the machine's choices. A machine that logged in before you could choose keeps sending as it did (`session_context: full` and the MCP server are recorded as its defaults), and `harnessforce status` and the next session start each show once how to choose again.
- 414d52e: Move the MCP server into its own plugin, `harnessforce-mcp` (`@harnessforce/claude-code-mcp-plugin`), so that it can be turned off without the hooks and skills. `harnessforce login` enables and installs it when the MCP server is on, and the first run of the new CLI and the plugin's `SessionStart` hook enable it on a machine that had the `harnessforce` plugin on before. The marketplace now installs both plugins at the version of the release, and the release tags that marketplace.
- 414d52e: `harnessforce config set plugin-auto-update off` pins the Harnessforce plugin at once to the release of the installed version: the Claude Code marketplace gets `autoUpdate: false` and the commit of the release tag as `source.ref` (the tag name before Claude Code 2.1.324), and the Codex marketplace is added again with that tag as `--ref`. `on` removes the pin. Releases before 0.10.0 cannot be pinned, because their marketplace names no version. `harnessforce login` now writes `autoUpdate` and `source.ref` only when the entry has no `autoUpdate` boolean, so a value you set in `/plugin` stays, and `harnessforce login --plugin-version <version>` pins the machine to that release. On a pinned machine the plugin's update lines name `harnessforce login --plugin-version`, and the CLI names the plugin update when the plugin is older than the oldest version it supports, including plugins that pass no version.
- a173c34: The record-session skill now links work to Issues with `harnessforce session start`, `candidates` and `complete`
  instead of the Harnessforce MCP tools, so it works the same whether or not the MCP server is on. It uses the MCP
  tools only on a machine that answers `organization_managed`. Add `harnessforce config get|set session-context
  none|minimal|full`. `full` (the default, and what earlier versions did) adds the whole Harnessforce introduction at
  session start, `minimal` adds the session ID, one line on whether the session is sent, and a short guide to linking
  it to an Issue, and `none` adds nothing. `harnessforce status` shows the choice, and with `none` says that Sessions
  are no longer linked to Issues automatically.
- 6eea0b9: `/harnessforce:setup` and Codex's `$harnessforce:setup` connect first with `harnessforce login --connect-only`, then show one screen with the presets, what each sends, what cannot be stopped and what never reaches Harnessforce, and ask once for a preset (and a second time for the Projects when the Workspace has more than one). They write the settings with `harnessforce login --preset`, import past sessions only with the team preset, and no longer ask whether to send content on its own. `harnessforce login --connect-only` lists the Projects to choose from when there are two or more.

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

## 0.9.0

### Minor Changes

- 8b4ba3f: Codex gets `$harnessforce:propose-improvements`: the plugin lists the `propose-improvements` skill for Codex, keeps it out of
  the skills Codex's model picks by itself (`agents/openai.yaml`), and the skill runs the same steps as
  `/harnessforce:insights` with `summarize.mjs --agent codex`, making suggestions for Codex's configuration (`AGENTS.md`,
  `.agents/skills`, `config.toml`, `hooks.json`) from Codex sessions only. `summarize.mjs` takes `--agent claude_code|codex`
  (default `claude_code`) and stops with the required CLI version line before running `harnessforce insights` when the CLI
  is older.
- 22a8ef0: Codex gets `$harnessforce:setup`, `$harnessforce:status`, `$harnessforce:import` and `$harnessforce:help`, skills
  under `codex/skills/` that only Codex reads. `$harnessforce:setup` runs the steps of `/harnessforce:setup` for Codex:
  it asks for approval before each CLI command it runs outside Codex's sandbox, runs `harnessforce config set
  send-content` and `harnessforce login` as one command, tells you to restart Codex, trust the hooks and run `codex mcp
  login harnessforce`, and confirms the first event when you run it again in the new session. `status`, `import` and
  `help` run only when you type them. `record-session` now points Codex users whose hook is not running to
  `$harnessforce:setup`. Hooks and the MCP server stay where `harnessforce login` writes them in Codex's `config.toml`, so
  a machine set up before needs no change.

### Patch Changes

- f6c1866: Describe the plugin as a plugin for Claude Code and Codex. The marketplace now also has
  `.agents/plugins/marketplace.json`, the file Codex reads first, with the same content as
  `.claude-plugin/marketplace.json`, and the Codex manifest is kept in the repository next to the Claude
  Code one.
- 5bebad1: `harnessforce insights` takes `--agent claude_code|codex`, which limits the "Not enough data" lines and the
  before and after of previous suggestions to that agent. `sufficient` in `--json` is now an object with
  `claude_code` and `codex`, each `true` when 10 or more sessions of that agent were analyzed, and the
  "Not enough data" line is shown for each agent ("Suggestions for Claude Code need at least 10", "Suggestions
  for Codex need at least 10"). The line "Suggestions are made from Claude Code sessions only" is gone. Suggestion
  records and each element of `followups` now carry `agent`. `/harnessforce:insights` passes
  `--agent claude_code` and needs CLI 0.10.0 or later.
- 30fe026: `/harnessforce:insights` no longer says that what the agent reads does not go to Harnessforce. It now says
  that what the agent reads is not part of the analysis results, and that, like any other work in the
  session, it is sent to Harnessforce as tool content when the session sends content and the Workspace
  stores it.

## 0.8.1

### Patch Changes

- f1ad6ed: When the Harnessforce MCP server is not connected, the `record-session` skill now has the agent relay the login message word for word in its final reply, with both the Claude Code (`/mcp`) and the Codex (`codex mcp login harnessforce`) commands. With Codex 0.172.0, the agent had reworded the message and dropped the command, or said it only in a progress update and left it out of the final reply.

## 0.8.0

### Minor Changes

- 14ab958: Codex can now install the Harnessforce plugin for its skills, so a Codex agent records sessions on Issues with `record-session` as Claude Code does. Run `codex plugin marketplace add lambda-script/harnessforce-agent` and `codex plugin add harnessforce@harnessforce-agent`. The plugin's new `.codex-plugin/plugin.json` gives Codex `record-session`, `using-harnessforce` and `diagram` only: Codex no longer loads the Claude Code hooks, the MCP server whose URL it cannot expand, or the commands (Codex keeps its hooks and MCP server from `harnessforce login`). `harnessforce login` shows the two commands after writing the Codex configuration, and `record-session` tells a Codex user how to fix a hook that is not running.

### Patch Changes

- 821e4ee: Codex sessions now send their config snapshot, so the Harness inventory counts the skills, rules, hooks, MCP servers, models and permissions Codex sessions run with, like Claude Code's. `harnessforce hook session-start` and `harnessforce hook subagent-start` collect what Codex reads: `AGENTS.md` (or `AGENTS.override.md`) in `CODEX_HOME` and at the repository root, skills in `.agents/skills` and `.codex/skills`, `config.toml` and `hooks.json` of the user layer, of `/etc/codex` (with `managed_config.toml` and the hooks of `requirements.toml`) and of a trusted project, and the enabled plugins as their manifest declares them. Like Claude Code's snapshot, it holds only names and hashes: header values, environment values, arguments, URL queries and the OAuth client secret are left out of the hashes. Hooks and permissions are named after their file (`config.toml:SessionStart`, `config.toml:permissions`) so they do not merge with Claude Code's settings. No new hook is needed. The `using-harnessforce` table now says both agents send the snapshot.
- cba7f9d: `harnessforce insights` now analyzes Codex rollouts in `~/.codex/sessions/` as well as Claude Code sessions, and sends their analysis reports with `agent: "codex"` (without `first_prompt_id`). The rollout's instructions, agent messages, shell commands, file changes and MCP calls are read as the Claude Code elements they correspond to, so the same rules and vocabulary decide the interventions, loops and MCP servers; the listed MCP servers come from the Codex configuration (`~/.codex/config.toml` and the trusted project's `.codex/config.toml`, not `CODEX_HOME`). A rollout that is not written in the paginated history format reports its interventions, loops and MCP servers as not measured. Subagent threads are not analyzed on their own: their responses count toward the parent's `subagent_models`, and they are imported with the parent before sending. Terminal-only usage adds `compactions`; Codex sessions have `null` auto and manual counts and match `frequent_compaction` from 2 compactions. Suggestions stay Claude Code only: `sufficient` and "Not enough data" count Claude Code sessions, a line says how many Codex sessions were analyzed, `harnessforce insights record` rejects a Codex session as evidence, and `/harnessforce:insights` judges its targets from Claude Code sessions. `analyzer_version` is now 1.2.0.
- e805010: The `record-session` skill now tells the user how to log in when the Harnessforce MCP tools are missing, instead of failing silently. Codex shows none of a server's tools until `codex mcp login harnessforce`, so the skill says once: "The Harnessforce MCP server is not connected, so the Issue cannot be read and the Session cannot be recorded. In Claude Code, run `/mcp` and sign in to harnessforce. In Codex, run `codex mcp login harnessforce`, then start a new session. If Codex has no MCP server named harnessforce, add it first as the Harnessforce docs for Codex describe", and continues the work.
  
  `/harnessforce:setup` now also tells Codex users the two commands that install the Harnessforce plugin for Codex and `codex mcp login harnessforce`, before they restart.
- 15d7a4f: Codex subagents are no longer dropped. A Codex subagent runs in its own thread, which Codex never starts with `SessionStart`, so Harnessforce could not tell which project its telemetry belonged to and discarded it. `harnessforce login` now adds a `SubagentStart` hook (`harnessforce hook subagent-start`, asynchronous) to Codex's `config.toml`: it registers the subagent's thread as its own session with the repository, branch and commit of the working directory, so the subagent's work is kept and linked to the same pull request and Issue as the parent session. It prints nothing, because Codex adds its output to the subagent's context. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table gains a `SubagentStart` row.
- 72cde2e: Codex no longer loses a session's registration when its `SessionStart` hook fails or times out. `harnessforce login` adds a `UserPromptSubmit` hook (`harnessforce hook user-prompt-submit`, asynchronous) to Codex's `config.toml`: on the first prompt of a session, it resends the registration `SessionStart` saved when that send failed, or registers the session from the prompt's working directory when `SessionStart` saved nothing. It sends nothing when `SessionStart` already registered the session. Run `harnessforce login` again and trust the new hook with `/hooks` in Codex. `harnessforce logout` removes it. The `using-harnessforce` table now describes the `UserPromptSubmit` row for both agents.
- ced6afb: The Claude Code plugin's work location hook now also runs on `PostToolUse` of `Bash` (`matcher` `^(Write|Edit|Bash)$`) and records the working tree of the absolute path a command first moves to (`cd <absolute path> &&` or `git -C <absolute path> ` at its start; not on Windows), so work a session or its subagents do only through shell commands in a worktree links to its pull request. Only commands that succeeded are observed, since a failed one runs `PostToolUseFailure`. Only that path is read; the rest of the command is neither recorded nor sent. The `using-harnessforce` text that both the plugin and `harnessforce` add to the context now lists `Bash` among the tools after which the working tree is noted.

## 0.7.0

### Minor Changes

- 2c7c440: Keep the hooks and Claude Code's `otelHeadersHelper` working after switching Node.js versions. The CLI keeps a launcher in a fixed location (`~/.local/share/harnessforce/bin`, or `%LOCALAPPDATA%\harnessforce\bin` on Windows), `harnessforce login` writes its absolute path into `otelHeadersHelper` and the Codex hooks, and the plugin hooks fall back to it when `harnessforce` is not on `PATH`. The plugin now warns at session start when it cannot find the CLI or when Claude Code cannot run `otelHeadersHelper`, and `harnessforce status` shows the CLI the hooks use and rewrites an `otelHeadersHelper` that names `harnessforce` to the launcher.

### Patch Changes

- 3dde9c0: Point the npm package homepage and the README link at https://harnessforce.dev.

## 0.6.3

### Patch Changes

- d6fdf8a: The diagram skill's portable block stays readable on GitHub in dark mode for sequence, ER, state and gantt diagrams. The block keeps its light theme on the dark page, where the titles, messages, conditions, section names and axis labels that stand on the page vanished in dark ink. `render.mjs --portable` now sets those text colors to `#64748b` through `themeVariables`, which reach every diagram type, instead of relying on CSS, which mermaid empties when a rule needs `>`.
- 7ec4e43: The diagram skill delivers one file per diagram. `render.mjs` without a delivery option writes the light and dark PNGs it looks at into `~/.cache/harnessforce-diagram/renders/` instead of next to the diagram. `--portable`, `--png` and `--svg` each write one file (a PNG or SVG in the light theme, `--theme dark` for a dark one), and the portable Markdown carries the `.mmd` after the block, which `render.mjs --source` writes back out, so a repository no longer keeps the `.mmd` or a light and dark pair of SVGs.
- eb5b69d: When `start_session` returns `forbidden` or `conflict` (this session belongs to another user), the record-session skill now tells the user why the work cannot be linked and continues without calling `start_session` again, calling `complete_session`, or guessing another session ID, for an Issue the user named as well as one picked from the candidates. A `forbidden` or `conflict` from `complete_session` is reported and not retried. The injected introduction lists this as a Red Flag.

## 0.6.2

### Patch Changes

- 6e76b3c: A machine that never chose whether to send content now sends it. When `~/.harnessforce/config.json` is missing or has no `send_content` key, `harnessforce login` writes the content variables as `1` for the categories the Workspace stores, and `harnessforce config get send-content` prints `on`. Run `harnessforce config set send-content off` to stop; `harnessforce login` keeps that choice. A file that cannot be read, is not a JSON object, or has a `send_content` that is not a boolean still means off. The message after content is turned on now ends with how to stop, and `harnessforce login` adds the managed settings line when the organization's managed settings also set the content variables. The plugin's setup, help and injected introduction say that content is sent by default.

## 0.6.1

### Patch Changes

- a5c1af9: `/harnessforce:insights` now finds `harnessforce` the same way the hooks do: it looks only in the absolute directories of `PATH`, skips the current directory and the repository it is in, and starts the npm `.cmd` shim on Windows with Node.js instead of `cmd.exe`. Before, a `harnessforce.cmd` (or `.bat`, `.exe`) placed in the opened repository could run in place of the CLI on Windows.
- 02b22d4: `harnessforce status` no longer prints terminal control characters or characters that change the text direction from the Workspace name and the setup step links, and `harnessforce run` drops the direction characters from issue titles too. Collecting the configuration now stops reading a file after 1 MiB even when the file reports a size of 0, so a repository that links `CLAUDE.md` to a Linux `/proc` file can no longer make `harnessforce run` or the hooks read without end. The diagram skill's render script no longer starts mermaid-cli on Windows, as its compatibility line already said.

## 0.6.0

### Minor Changes

- f66fbd3: The CLI commands now use the common names. `harnessforce init` is `harnessforce login`, and `harnessforce tune` is `harnessforce insights` (`--report-only` is `--quiet`, `--print-schedule` is `insights schedule`, `--purge` is `insights clear`, and `tune record` is `insights record`). It keeps its files in `~/.harnessforce/insights/` and reads `insights.send_report`; the old `tune` files and setting are not read. The old names are removed. `harnessforce logout` revokes this machine's ingest key and login and removes the settings `login` wrote. Whether this machine sends prompts and responses is now `harnessforce config set send-content on|off` instead of `login --send-content`, and logging in again keeps that choice. `harnessforce login` says what it waits for and how to cancel before opening the browser, exits 130 on Ctrl+C, and ends with the next command to run. Not being logged in and a changed destination now have their own messages. `/harnessforce:tune` is `/harnessforce:insights`, and the plugin needs CLI 0.7.0.
- a869991: `harnessforce` now answers a bad argument with what is wrong and the usage of that command, and exits 2 (`otel-headers` and `hook` still exit 1). An unknown command suggests the closest one (`harnessforce stauts` → `Did you mean "status"?`), and `harnessforce` with no command prints the overview help. `harnessforce --help` lists the commands your agents run (`otel-headers`, `hook`, `insights record`) apart from yours. `harnessforce top --once` no longer prints the key hints of the live view. `harnessforce status` names each of `claude` and `codex` that is older than the oldest version the Harnessforce hooks support, and `--json` adds `outdated_agents`. `/harnessforce:status` now shows the connection status from `harnessforce status` before the sessions on this machine, and `/harnessforce:run` is removed: `/harnessforce:help` explains running `harnessforce run` in a terminal.
- 2c694e7: Add the experimental `diagram` skill (`/harnessforce:diagram`), which draws architecture, CI/CD, state, error-flow, ER, Gantt and sequence diagrams of a repository in Mermaid and renders them with product logos. Rendering downloads mermaid-cli and Chromium on first use, and the logos come from public icon sites.
- c1c8b21: The introduction that the Harnessforce hook adds to every Claude Code and Codex session now tells the agent which Harnessforce skill to use for which request (including the `diagram` skill), lists every hook with what it sends (it had left out the usage summary sent at session end), says that Codex telemetry carries tool arguments and results, and names more of the mistakes to stop at.

## 0.5.1

### Patch Changes

- 6a297bd: Name the session and the Workspace in the messages people see. `harnessforce status` and `/harnessforce:setup` title step 5 "Wait for your first session", the hooks say "The Workspace's ingest key has been revoked" for a revoked Workspace key, and `harnessforce init --help` says that the Codex `config.toml` holds the user ingest key in plain text.

## 0.5.0

### Minor Changes

- 1d367ab: Harnessforce calls the record of an agent's work on an Issue a Session, and the agent's own session ID the agent session ID.
  
  - The session registration, session import, session work location, config snapshot, analysis report and session usage summary schemas name the agent's session ID `agent_session_id` instead of `session_id`. The ingest event uses the event types `session.started` and `session.completed` and the entity type `session` instead of `run.started`, `run.completed` and `run`.
  - The SessionStart hooks add `harnessforce agent_session_id: <agent_session_id>` to the context instead of `harnessforce session_id: <session_id>`.
  - The `record-run` skill is now `record-session`. It registers the Session with the MCP tool `start_session` (input `agent_session_id`) and closes it with `complete_session` (input `session_id`), which replace `start_run` and `complete_run`.
  - `harnessforce tune --json` writes `agent_session_id` for each analyzed session, and `harnessforce tune record` takes `evidence_agent_session_ids` and writes `attributed_agent_session_id`. `harnessforce top --json` writes `agent_session_id`.
  - `/harnessforce:setup` says "Your first session arrived." when step 5 is done.

### Patch Changes

- f101fc9: The Codex `SessionStart` hook now warns "Codex is sending telemetry to Harnessforce every second. Start Codex with `harnessforce run -- codex` to send it every minute" when the `[otel]` exporter in Codex's `config.toml` sends to Harnessforce and `OTEL_BLRP_SCHEDULE_DELAY` is missing or not an integer of at least 60000, that is, when Codex was started without `harnessforce run`. Registration is still sent. The `Stop` hooks of Codex and Claude Code no longer read the ingest key (Claude Code starts `harnessforce otel-headers` for it) in a turn whose repository and branch pairs are the ones already sent.

## 0.4.0

### Minor Changes

- ac0d2e0: Show one line when the installed CLI is older than the plugin needs (CLI 0.4.0 or later). At a session start that registers, the hook runs `harnessforce --version` (up to 1 second) and shows "Harnessforce plugin needs CLI 0.4.0 or later, but CLI <version> is installed. Update it: `npm install -g @harnessforce/cli@latest`" at every start, even with `NO_UPDATE_NOTIFIER` or `CI` set. `/harnessforce:setup` does the same check in step 3, and before step 9 after the restart, and stops at step 3 with the same line. Neither updates the CLI, and sending does not stop. The local marketplace build, which installs the CLI from the same build, does not check.

### Patch Changes

- 8823919: The `record-run` skill now searches candidate Issues with `-status:resolved,not_planned <word>`. The previous `-status:done,canceled` used statuses that Issues no longer have, so `list_issues` rejected the query and no candidate was shown. The skill also says that the first MCP login chooses a Workspace and a Project.
- 9a23ee7: `/harnessforce:setup` passes on, as it is, the line `harnessforce init` prints when it repairs the status line left by the retired `harnessforce usage-limits` command.

## 0.3.1

### Patch Changes

- c8ccda0: `/harnessforce:setup` can now be started by the agent when you ask it to set up Harnessforce, ends only with the defined last lines (including where it stopped), shows the remaining workspace steps from `harnessforce status --json`, keeps going when the import fails, explains an `EACCES` npm install failure, updates an unsupported CLI, and asks Codex users to trust the `SessionStart`, `PostToolUse` and `Stop` hooks in `/hooks`. The `record-run` skill no longer passes the repository, branch or commit to `start_run`, and offers once to link committing work without an Issue to an existing Issue. `harnessforce otel-headers --help` lists the exit codes 3, 4, 5 and 1, and `harnessforce import --help` says that only Codex sessions send the commit.

## 0.3.0

### Minor Changes

- 576af6c: `harnessforce init` now reads the Workspace's content settings (`content`) from the credentials response and writes the four Claude Code content variables (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT`) as `1` for the categories you send with `--send-content` and the Workspace stores, and as an explicit `0` otherwise. It writes Codex's `log_user_prompt` and `log_agent_responses` the same way. It prints which categories are on, who can read them and the retention days. `/harnessforce:setup` now offers to send content with "send" selected by default.
- a8d81f3: Link runs to the pull requests of the branches a session moves to. The Claude Code plugin hooks (`CwdChanged`, `Stop`, and `PostToolUse` for `Write` and `Edit`) and the Codex hooks (`harnessforce hook post-tool-use` for `apply_patch` and `harnessforce hook stop`) record the repository and branch of each Git working tree the session works in, and send them to `/v1/sessions/locations` at the end of a turn in which they changed. Only the agent, the session ID and up to 10 pairs of repository and branch are sent, never paths, commits, file names or the content of edits. `harnessforce init` now writes the two Codex hooks too; run it again and trust the hooks in `/hooks`. `@harnessforce/semconv` adds the `session-work-location` schema.

## 0.2.0

### Minor Changes

- f440693: Declare the client version on requests to Harnessforce and act on the update status the server returns. A newer version, an upcoming deadline after a security fix, or an unsupported version is shown in one line with the command to update. While a version is unsupported, the CLI and the hooks stop sending to Harnessforce without stopping the agent session, and check again without credentials after 24 hours. `harnessforce init` turns on automatic updates for the Harnessforce plugin marketplace in Claude Code; `harnessforce init --no-plugin-auto-update` turns them off.
- a037024: Make all user-facing text English only: the CLI output, the hook warnings, the loopback page, and the plugin commands, skills, and docs. The consent text of `harnessforce usage-limits on` no longer switches to Japanese by locale.
- f68d5b9: Add the `/harnessforce:status`, `/harnessforce:import`, `/harnessforce:usage-limits`, `/harnessforce:run` and `/harnessforce:help` commands, which wrap the `harnessforce` CLI inside a Claude Code session. `/harnessforce:status` summarizes `harnessforce top --once --json`; `/harnessforce:usage-limits` only shows the state and leaves turning sharing on or off to you.
- 7506e88: Follow the retirement of Plan, Decision, Definition of Done, native Issue creation and usage limits in Harnessforce. The `record-run` skill only starts and completes a Run, and no longer calls `record_plan`, `record_action`, `record_definition_of_done_items` or `create_issue`. `harnessforce usage-limits` and `/harnessforce:usage-limits` are removed, and `/harnessforce:setup` no longer offers to share usage limits. `@harnessforce/semconv` drops the `hf.cycle.id` attribute. If you ran `harnessforce usage-limits on` earlier, restore the `statusLine` in your Claude Code user settings by hand.
- 3079a53: When telemetry cannot be sent, the session now says why in one line at its start, with the fix: no ingest key in the keychain, a keychain that could not be read, a destination that differs from the one `harnessforce init` saved, or missing Claude Code telemetry settings. Codex shows its warnings in its UI through `systemMessage` instead of plain text. `harnessforce otel-headers` exits 3 when there is no key and 4 when it withholds the key, and on Linux moves a key kept in the kernel keyring to an unlocked Secret Service so a reboot no longer loses it.

### Patch Changes

- b21372c: Make the `record-run` and `using-harnessforce` skills add Definition of Done items with `record_definition_of_done_items` when the Issue has none, so a person only has to review them.
- c3a4521: Rename the MCP tool `record_decision` to `record_action` in the `record-run` and `using-harnessforce` skills, so the agent calls the tool under the name the Harnessforce server now exposes.
- bb5873b: Make the `record-run` skill record the user's decisions (choosing an option, approving or rejecting a plan, setting scope) as Actions without asking.
- 33bcd76: Leave the values that can carry credentials out of the hook and MCP server hashes in the config snapshot: `env` and `headers` values, `args`, and the userinfo, query and fragment of URLs. `harnessforce tune record` hashes hook and MCP server proposals the same way. Hook and MCP server versions change once after the update.
- 337b7e6: `/harnessforce:setup` now relays the reasons and the next step that `harnessforce import` prints when it imports nothing.
