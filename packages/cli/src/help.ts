// `harnessforce --help`と`harnessforce <command> --help`の文面。送る／送らないの記述は
// 実装（import/send.ts、insights、hook）とHarnessforce本体のspecが正である。

type CommandHelp = {
	summary: string;
	text: string;
};

const SENDS_NOTHING_LOCAL =
	"Nothing. It reads local files only and makes no network request.";

const COMMANDS = {
	login: {
		summary: "Log in and connect this machine to a Workspace",
		text: `Usage: harnessforce login [--preset metadata|team] [--projects <key,...>]
                          [--send-content on|off] [--mcp on|off] [--dry-run]
                          [--usage-limits on|off]
                          [--port <port>] [--plugin-version <version>]
                          [--no-plugin-auto-update]
       harnessforce login --agent claude_code|codex [--config-dir <path>]
                          [--preset metadata|team]
       harnessforce login --connect-only [--port <port>]

When to use:
  Once per machine, before anything else, and again whenever the login expires.

What it does:
  Opens your browser to log in to a Workspace, then stores a user ingest key and
  an API token in the OS keychain. It configures Claude Code (user settings) and
  Codex (config.toml) to export telemetry to the Workspace, for the agents found
  on this machine. What is sent follows the preset this machine chose:
  metadata (no prompts or responses, no MCP server, minimal session context)
  or team (prompts and responses, the MCP server, full session context).
  --send-content and --mcp change one value of the preset. Logging in again
  keeps the choices unless you pass an option. In a terminal it shows the
  presets and asks; elsewhere, pass --preset. When the Workspace has more than
  one Project, it also asks which Projects to send (--projects elsewhere).
  It writes only Harnessforce's own values: a destination
  or helper you set yourself, other plugins and hooks, permissions, and other MCP
  servers stay as they are. It prints what it changes before writing.

Options:
  --preset metadata|team
                    Choose what this machine sends. The first choice also
                    turns off require-link and omit-config-and-usage unless
                    you set them.
  --projects <key,...>
                    The keys of the Projects to send, when the Workspace has
                    more than one.
  --connect-only    Log in and store the keys, then show the presets and stop
                    without writing agent settings. A "harnessforce login"
                    within an hour writes them without logging in again.
  --send-content on|off
                    Send prompts, responses, and tool input and output from
                    this machine (only the categories the Workspace stores).
  --usage-limits on|off
                    Send how much of your Claude Code and Codex usage limits you
                    have used and when each resets (on unless you turn it off).
                    The limits belong to your own plan and include use outside
                    work. To read them from Claude Code, login wraps the status
                    line in your user settings with "harnessforce status-line";
                    what your status line shows stays the same. "on" also wraps
                    a status line that something else put there since.
  --mcp on|off      Turn on the Harnessforce MCP server for Claude Code and
                    Codex. On a machine that is logged in, use "harnessforce
                    config set mcp on|off" instead: it changes the same choice
                    and applies it without logging in again.
  --dry-run         Print the files, keys, and values it would write, and write
                    nothing. It does not log in.
  --port <port>     Loopback port for the login callback, 1-65535 (default 8080).
  --plugin-version <version>
                    Pin the Harnessforce plugin to that release, on a machine
                    that pinned it ("harnessforce config set plugin-auto-update
                    off"). Use it to move to another version.
  --no-plugin-auto-update
                    The same as "harnessforce config set plugin-auto-update
                    off" before logging in.
  --agent claude_code|codex
                    Configure only this agent. This machine must have chosen
                    its preset already. It cannot be used with --projects,
                    --send-content, --mcp, --usage-limits or --connect-only,
                    which change this machine's choices.
  --config-dir <path>
                    With --agent: write that agent's settings into this
                    directory (the agent's CLAUDE_CONFIG_DIR or CODEX_HOME),
                    and give the directory its own --preset (kept when
                    omitted later). The preset of a
                    directory only narrows this machine's choices: it can turn
                    content off or require harnessforce link, never the other
                    way. Sessions whose CLAUDE_CONFIG_DIR or CODEX_HOME is that
                    directory follow it.

Sends:
  The login exchange with the Workspace. After login, the agents you run send
  telemetry (token counts, tool names, timings) with that key.
  Each Claude Code and Codex turn also carries how much of your usage limits
  you have used (--usage-limits off leaves it out).

Does not send:
  Prompt text, model responses and tool input or output (unless send-content is
  on and the Workspace stores that category), code diffs, and secrets. The keys
  stay in the OS keychain; Codex reads the user ingest key through
  "harnessforce otel-headers --agent codex".

Exit codes:
  0  Connected and configured, or connected only (--connect-only, or no preset
     was chosen in the terminal).
  1  Failed (login timed out, keychain unavailable, or a write failed), no
     preset was chosen where it cannot ask, or the Projects to send were not
     chosen. The reason is printed.
  2  Bad arguments. The reason and the usage are printed to stderr.
  130  Cancelled with Ctrl+C. Nothing was changed.

Examples:
  harnessforce login
  harnessforce login --preset metadata
  harnessforce login --preset team --projects WEB,API
  harnessforce login --connect-only
  harnessforce login --agent codex --config-dir ~/work/.codex --preset metadata
  harnessforce login --dry-run
  harnessforce login --port 8081
`,
	},
	logout: {
		summary: "Revoke this machine's login and remove its settings",
		text: `Usage: harnessforce logout

When to use:
  Before you hand over or retire this machine, or to stop sending from it.

What it does:
  Revokes the user ingest key and the login of this machine in each Workspace it
  is logged in to, then removes them from the OS keychain and removes the
  settings that "harnessforce login" wrote to Claude Code and Codex. The
  send-content setting and the files in ~/.harnessforce/ are kept. Managed
  settings from your organization are not changed.

Sends:
  One revoke request per Workspace, to the Harnessforce it logged in to.

Does not send:
  Anything else.

Exit codes:
  0  Logged out, or there was nothing to log out.
  1  Failed. If communication failed or the keychain was unavailable, the login
     stays active. If removing it from the keychain or the settings failed, it
     is already revoked. Either way, run it again.
  2  Bad arguments.

Examples:
  harnessforce logout
`,
	},
	config: {
		summary: "Choose what this machine sends",
		text: `Usage: harnessforce config preset [metadata|team]
       harnessforce config get send-content
       harnessforce config set send-content on|off
       harnessforce config get|set send-recordings [on|off]
       harnessforce config get|set agents [claude_code,codex]
       harnessforce config get|set mcp [on|off]
       harnessforce config get|set require-link|omit-config-and-usage [on|off]
       harnessforce config get|set repository-rules [on|off]
       harnessforce config get|set session-context [none|minimal|full]
       harnessforce config get|set plugin-auto-update [on|off]
       harnessforce config add|remove include-project <project key> [--workspace <id>]
       harnessforce config add|remove exclude-repository <owner/name>

When to use:
  To choose what this machine sends. The choices stay when you log in again.

Settings:
  preset                 metadata or team: sets send-content,
                         send-recordings, mcp and session-context together. Changing one of them
                         afterwards keeps the preset name, and
                         "harnessforce status" shows the difference. The
                         first preset chosen also sets require-link (on for
                         metadata) and plugin-auto-update (off for metadata)
                         when this machine has no value for them.
  agents                 The agents "harnessforce login" configures.
  mcp                    The Harnessforce MCP server for Claude Code and Codex.
  send-content           Send the prompts you type, model responses and tool
                         input and output.
  send-recordings        Send the recordings of the verification browser with
                         "harnessforce recordings upload". Independent of
                         send-content. "on" needs a login and shows whether the
                         Workspace stores them, who can read them and for how
                         long.
  require-link           Send only repositories linked on this machine.
  omit-config-and-usage  Do not send the config snapshot and the usage summary.
  repository-rules       Let the hooks run "harnessforce rules build", which
                         starts your agent once when the rules or tool
                         settings of a repository change. On by default,
                         off with the metadata preset.
  plugin-auto-update     Let Claude Code and Codex update the Harnessforce
                         plugin (on), or pin it to the version installed now
                         (off).
  session-context        What the hook adds to each agent session: full (the
                         Harnessforce rules), minimal (the session ID, whether
                         the session is sent, and how to link it to an Issue),
                         or none. With session context none, Harnessforce stops
                         linking Sessions to Issues automatically. Sessions are
                         linked only when you start the agent with
                         \`harnessforce run --issue\`, or through pull requests.

What it does:
  get prints "on" or "off" (for session-context and agents, its value). "get
  send-content" prints "off" on a machine that sends nothing because no preset
  is chosen. set
  saves the choice in ~/.harnessforce/config.json. "preset" and "agents" take
  effect at the next "harnessforce login".
  "set mcp" applies at once to Claude Code and Codex, without a login: the
  ingest key of this machine does not change. "on" installs the harnessforce-mcp
  plugin in Claude Code and writes the server to Codex's config.toml, then
  prints what is left: reload or restart, log in to the MCP server, and choose
  the one Project it reads. When the plugin cannot be installed, nothing is
  changed. "harnessforce status" shows how to check the login and the Project,
  and how to read another Project.
  "set send-content" also rewrites the content settings of Claude Code and
  Codex: "on" sends only the categories the Workspace stores; "off" stops
  Claude Code from sending them after a restart. Codex's own settings cannot
  stop it from emitting tool arguments and tool output, so Harnessforce's local
  forwarder removes them before sending, once this CLI has pointed Codex at it
  on its first run; a Codex session started before that keeps its old
  destination ("off" removes both; "on" sends them when the Workspace stores
  that category).
  "set plugin-auto-update" applies at once, even when the value is the same:
  "off" pins the Claude Code marketplace to the commit of the release tag of
  the installed plugin and adds the Codex marketplace again with that tag;
  "on" removes the pin. Where there is nothing to apply it to yet, the next
  "harnessforce login" applies it.

  "add include-project" agrees to send the repositories assigned to that
  Project, and "remove" withdraws it. "add exclude-repository" stops sending
  one repository of a Project you agreed to. This machine can only narrow what
  the Workspace assigned: it cannot add a repository the Workspace did not
  assign to a Project.

  Older CLI versions ignore require-link and omit-config-and-usage, so do not
  downgrade the CLI while either is on.

Sends:
  "set send-content on" on a logged-in machine reads the content settings of the
  Workspace, and so does "set send-recordings on". "set plugin-auto-update off" looks up the commit of the release
  tag on GitHub and, when the plugin is not installed, the latest version on
  npm. "set mcp on" has Claude Code download the harnessforce-mcp plugin from
  GitHub and npm when it is not installed. Nothing else is sent.

Does not send:
  Anything for every other form.

Exit codes:
  0  Done.
  1  The settings could not be read or written, the harnessforce-mcp plugin
     could not be installed, the Workspace settings could not be read, or the
     Project is not in the list of a logged-in Workspace.
  2  Bad arguments.

Examples:
  harnessforce config preset metadata
  harnessforce config set send-content off
  harnessforce config set mcp on
  harnessforce config add include-project ENG
  harnessforce config add exclude-repository acme/private-notes
  harnessforce config set require-link on
`,
	},
	check: {
		summary: "Show whether this directory's repository is sent, and why",
		text: `Usage: harnessforce check [--json] [--issue <identifier>]

When to use:
  To see whether sessions started in this directory are sent, the reason when
  they are not, and the command to run next.

What it does:
  Decides from the files on this machine only: the list of repositories
  assigned to Projects that login fetched, and ~/.harnessforce/config.json.
  Hooks and "harnessforce otel-headers" use the same decision. With --issue it
  also resolves the Issue and compares its Project with the repository's.

Options:
  --json                 Print one JSON object: result, workspace, project,
                         repository, reason, next_command.
  --issue <identifier>   Also check that the Issue belongs to the Project of
                         this repository.

Results:
  send, not_logged_in, client_unsupported, no_preset, agent_not_selected,
  unidentified, copy_stale, assignment_requested, fork_of_assigned,
  workspace_ambiguous, not_assigned, not_consented, excluded, not_linked,
  issue_not_found, issue_project_mismatch.

Sends:
  Nothing without --issue. With --issue, one request that reads the Issue.

Does not send:
  Anything else.

Exit codes:
  0  The result is "send".
  6  Any other result. The reason is printed.
  1  The Issue could not be resolved (not logged in, or communication failed).
  2  Bad arguments.

Examples:
  harnessforce check
  harnessforce check --json
  harnessforce check --issue ENG-42
`,
	},
	link: {
		summary:
			"Make this repository send to a Project, and record it on this machine",
		text: `Usage: harnessforce link [--project <key>] [--create-project <name>]
                         [--workspace <id>] [--repository <owner/name>] [--yes]
       harnessforce link --remove [--repository <owner/name>]

When to use:
  When "harnessforce check" or "harnessforce status" names it: the repository
  is not in a Workspace, not assigned to a Project, assigned in more than one
  Workspace, or assigned to a Project this machine has not agreed to send.

What it does:
  Logs in first if this machine is not logged in. Reads the state of the
  repository in Harnessforce, then:
  - not imported by the GitHub App: opens the page to add it on GitHub and
    waits up to 10 minutes for the import.
  - not assigned: an Owner or Admin chooses a Project (or creates one) and
    assigns the repository; a Member chooses a Project and sends a request to
    the Owners and Admins. Nothing is sent until they answer, and nothing needs
    to be run again after that.
  - assigned: shows the Project.
  Then records the link (Workspace and Project) in ~/.harnessforce/config.json,
  agrees to send that Project, and prints the result of "harnessforce check".
  A repository has one link: linking it in another Workspace replaces it.
  Stopping it keeps what was already done in Harnessforce and sends nothing.

Options:
  --project <key>          Use this Project instead of asking.
  --create-project <name>  Create a Project with this name and use it. The key
                           is made from the name unless --project gives it.
                           A Project is created only with this option, or
                           when you choose "new" from the list.
  --workspace <id>         Use this Workspace instead of asking.
  --repository <owner/name>
                           Link this repository instead of the one in this
                           directory. Fork checks are skipped.
  --yes                    For a fork whose upstream is assigned, assign the
                           fork without asking.
  --remove                 Remove the link of the repository. The Projects
                           this machine agreed to send stay as they are.

Sends:
  With the API token of "harnessforce login": the repository name to read its
  state, and, as you choose, the Project to create, the assignment, or the
  request to assign it.

Does not send:
  Sessions, code, or anything from this machine's agents.

Exit codes:
  0  Linked (the printed check result may still be waiting for an answer), or
     the link was removed.
  6  Cannot be sent: not a GitHub repository, the Viewer role, the import
     did not finish within 10 minutes, or you chose to point origin at the
     upstream of a fork.
  1  Not logged in, the login expired, communication failed, or the link could
     not be recorded.
  2  Bad arguments.

Examples:
  harnessforce link
  harnessforce link --project ENG
  harnessforce link --create-project "Web app" --project WEB
  harnessforce link --repository acme/web --workspace 0f6c2a4e-1b9d-4c3e-8a7f-2d5e6b9c1a30
  harnessforce link --remove
`,
	},
	session: {
		summary:
			"Link this agent session to an Issue (used by the record-session skill)",
		text: `Usage: harnessforce session start --issue <identifier> --agent <claude_code|codex|grok_build|antigravity>
                                  --agent-session-id <ID> [--json]
       harnessforce session candidates --agent-session-id <ID> <word>... [--json]
       harnessforce session complete --session-id <session_id> [--json]

When to use:
  Your agent runs these to link its session to an Issue: when you name an
  Issue, when the branch names one, or when it asks you once which Issue the
  work is for. The session ID is the "harnessforce agent_session_id" line the
  session starts with.

What it does:
  start       Decides as "harnessforce check --issue" does, then records the
              session as a Session of the Issue and prints its session_id.
  candidates  Searches the open Issues of this repository's Project for 1 to 3
              words and prints up to 5, most recently updated first. Once it
              has printed candidates, later calls in the session answer
              already_asked.
  complete    Records that the Session is complete, in the Workspace start
              recorded it in.
  After forbidden or conflict, start answers the same for that session without
  asking Harnessforce again. On a machine that sends with a Workspace key your
  organization distributed, every action answers organization_managed: record
  with the Harnessforce MCP tools instead.

Options:
  --json   Print one JSON object with "result": started, completed,
           candidates, a result of "harnessforce check", forbidden, conflict,
           already_asked, or organization_managed.
  --help   Show this help.

Sends:
  With the API token of "harnessforce login": the Issue lookup, the Issue
  search, the Session registration (Issue, agent, and session ID; no
  repository, branch, or commit), and the completion.

Does not send:
  Prompts, code, or anything else from the session.

Exit codes:
  0  Recorded, or candidates printed.
  6  Not recorded. The reason is printed.
  1  Not logged in, the login expired, communication failed, or complete
     found no registration of the Session.
  2  Bad arguments.

Examples:
  harnessforce session start --issue ENG-42 --agent claude_code --agent-session-id 3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d
  harnessforce session candidates --agent-session-id 3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d login timeout
  harnessforce session complete --session-id 01990000-0000-7000-8000-000000000005
`,
	},
	recordings: {
		summary: "Send a recording of the verification browser",
		text: `Usage: harnessforce recordings upload <file.rrweb.ndjson.gz> --agent <claude_code|codex>
                                      --agent-session-id <ID> --result <passed|failed>

When to use:
  After a runtime verification, once per recorded journey. Run it in the
  repository that was verified, on the machine you logged in on (not inside a
  container), or inside the VM of a Claude Code cloud session.

What it does:
  Reads the recording and the <name>.rrweb.json file next to it, and, when
  send-recordings is on and this repository is sent, uploads the recording
  with the current commit. A recording larger than 10 MiB gzipped is not sent.

  In a Claude Code cloud session there is no login and no send-recordings.
  The recording is sent only when the cloud ingest key in the environment's
  network secret allows recordings, to the ingest of HARNESSFORCE_URL (or of
  this build), without the command reading the key.

Options:
  --agent             The agent that ran the verification.
  --agent-session-id  Its session ID.
  --result            The result of the verification.
  --help              Show this help.

Sends:
  The recording as it is (the DOM, the text on the pages and the actions of the
  verification browser, the console output (including uncaught errors) and the
  URLs of requests), the repository, the commit, the agent session ID, the
  journey name, the result, the start and end times, the event count, and the
  names of what was not recorded. Only the values in input fields and the page
  text matched by recording.mask in .claude/verification.json are masked;
  nothing in the console output is masked.

Does not send:
  Anything when send-recordings is off, when this repository is not sent, or
  when the recording is larger than 10 MiB.

Exit codes:
  0  Uploaded, or not sent because send-recordings is off or the recording is
     too large. In a Claude Code cloud session, also when the key does not
     allow recordings or Harnessforce cannot be reached. The reason is printed.
  6  This repository is not sent. The reason is printed.
  1  The recording could not be read, the login is missing, or Harnessforce
     did not accept it.
  2  Bad arguments.

Examples:
  harnessforce recordings upload evidence/sign-in.rrweb.ndjson.gz --agent claude_code --agent-session-id 3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d --result passed
`,
	},
	import: {
		summary: "Send past local sessions to the Workspace",
		text: `Usage: harnessforce import [--json] [--claude-config-dir <dir>] [--codex-home <dir>]

When to use:
  Right after login, to backfill sessions that ran before Harnessforce was
  connected. It is safe to run again; sessions already sent are skipped.

What it does:
  Reads Claude Code and Codex session records on this machine, keeps the
  sessions of repositories assigned to a project and inside the Workspace's
  import window, and sends a summary of each. When it imports nothing, it prints why
  and what to do next. It then lists each repository with the Workspace and
  project it was sent to, and how many of its sessions were imported, already
  sent, or not imported (and why).

Options:
  --json                    Print the result as one JSON object instead of text.
  --claude-config-dir <dir> Read Claude Code records from this absolute path
                            instead of ~/.claude (or CLAUDE_CONFIG_DIR in
                            ~/.claude/settings.json).
  --codex-home <dir>        Read Codex records from this absolute path instead
                            of ~/.codex. The CODEX_HOME and CLAUDE_CONFIG_DIR
                            of the shell are never read.

Sends:
  Per session: agent, session ID, repository, branch, start and end time,
  model, input and output token counts, and tool call counts. Claude Code
  sessions also send the first prompt ID; Codex sessions also send the commit
  the session started on.

Does not send:
  Prompt text, model responses, tool input or output, and code diffs. Sessions
  of repositories not assigned to a project are not sent.

Exit codes:
  0  Finished (including "nothing to import").
  1  Not logged in, keychain unavailable, a limit was reached, or sending failed.
  2  Bad arguments.

Examples:
  harnessforce import
  harnessforce import --json
  harnessforce import --codex-home /data/codex
`,
	},
	collect: {
		summary:
			"Record a Codex cloud task (run by the environment's setup script)",
		text: `Usage: harnessforce collect setup codex
       harnessforce collect [--watch | --post-commit]

When to use:
  In a Codex cloud environment only. The environment's setup script runs
  "harnessforce collect setup codex" once, and the repository's AGENTS.md asks
  the agent to run "harnessforce collect" before it finishes the task. On any
  other machine it does nothing: the hooks already record local sessions.

What it does:
  "setup codex" marks this machine as a Codex cloud VM (~/.harnessforce/cloud.json),
  starts "harnessforce collect --watch" in the background, writes a BASH_ENV
  script that restarts it from the agent's shell, and points git's
  core.hooksPath at hooks that run the repository's own hooks and record each
  commit. "--watch" sends the running totals every 30 seconds; with no option it
  sends them once. It reads the Codex session records (CODEX_HOME, or ~/.codex)
  and sends to the Harnessforce ingest of this build, through the environment's
  proxy, with the value of HARNESSFORCE_INGEST_KEY (the placeholder of a
  network secret) as the key. It never reads the keychain or
  HARNESSFORCE_ENDPOINT.

Sends:
  Per session: agent, session ID, repository, branch, start commit, start and
  end time, model, token counts, tool call counts, and the commits made in the
  session.

Does not send:
  Prompt text, model responses, tool input or output, code diffs, and the host's
  CPU, memory, and disk.

Exit codes:
  0  Finished, including when nothing was sent (no marker, no key, or the
     ingest could not be reached), so the task never stops.
  2  Bad arguments.

Examples:
  harnessforce collect setup codex
  harnessforce collect
`,
	},
	status: {
		summary: "Show the Workspace setup steps that remain",
		text: `Usage: harnessforce status [--json]

When to use:
  Any time you want to see what this machine sends from this directory, and,
  after login, which setup steps of the connected Workspace remain and whether
  this repository is assigned to a project.

What it does:
  Says in one line ("Sent from here") what Claude Code and Codex on this machine
  send from the repository of the current directory, where, and why: the preset
  this machine chose, an excluded repository, or managed settings. A machine
  that is not logged in gets this line too.
  Reads the setup checklist of the connected Workspace and the list of
  repositories assigned to a project, and prints your role, each step (done, to
  do with its URL, or "?" when it cannot be read), and whether the repository of
  the current directory (its origin remote) is assigned to a project. It also
  runs "claude --version" and "codex --version" and names each agent older than
  the oldest version Harnessforce supports.

Options:
  --json   Print the checklist, the repository and the outdated agents as one
           JSON object.

Sends:
  Read requests with the API token. It writes nothing.

Does not send:
  The URL of the origin remote: it is compared on this machine. The agent
  versions it reads.

Exit codes:
  0  The status was read, whether or not steps remain. Also when this machine is
     not logged in or the keychain cannot be read: the one line is printed, and
     the reason the rest is missing goes to stderr.
  1  The login expired or communication failed. With --json, also when this
     machine is not logged in or the keychain cannot be read.
  2  Bad arguments.

Examples:
  harnessforce status
  harnessforce status --json
`,
	},
	"otel-headers": {
		summary: "Print the telemetry auth header (used by Claude Code and Codex)",
		text: `Usage: harnessforce otel-headers [--local]

When to use:
  You normally never run it. Claude Code calls it as its otelHeadersHelper,
  and Codex calls it with --local as its [otel].headers_helper.

What it does:
  Prints {"Authorization": "Bearer <key>"} as JSON on stdout. The key is the
  Workspace key from the managed settings file if it has one. Otherwise it
  decides, as "harnessforce check" does, whether the repository of the current
  directory (where the session started) is sent, and prints the ingest key of
  the Workspace it is sent to. The first decision is kept for the agent
  process, so a session does not start or stop sending part-way.

  With --local, it prints the token of the local forwarder that Codex sends to
  (https://127.0.0.1 on this machine), not an ingest key. On Linux and macOS it
  starts the forwarder when it is not running and waits until it answers
  (up to 8 seconds). On Windows it does not start it: the Codex hooks and
  "harnessforce login" do, and it waits up to 8 seconds, then prints the token
  and exits 0 even if the forwarder has not answered. The forwarder decides for
  each record which session it belongs to and sends only the sessions the
  hooks decided to send, with the key of that session's Workspace.

Options:
  --local   Print the forwarder token for Codex.

Sends:
  ${SENDS_NOTHING_LOCAL} With --local it asks the forwarder on 127.0.0.1 whether
  it is running.

Does not send:
  Anything. Do not paste its output into chats or logs: it contains the key
  (or, with --local, the forwarder token).

Exit codes:
  0  Header printed.
  3  No key for the Workspace (not logged in, or the keychain item is gone, for
     example after a reboot cleared the kernel keyring). Also always with the
     retired "--agent codex" form that earlier versions wrote to config.toml.
  4  The destination was not verified: it differs from the origin login pinned,
     or, for the Workspace key, from every origin the managed settings file sets.
  5  This CLI version is unsupported. The keychain is not read.
  6  The repository of the current directory is not sent. The reason is printed
     to stderr; "harnessforce check" shows it too. Not with --local.
  1  Any other failure (keychain unavailable, read failed, timed out, the
     forwarder could not be started, or bad arguments).
  Nothing is printed to stdout unless the exit code is 0.

Examples:
  harnessforce otel-headers
  harnessforce otel-headers --local
`,
	},
	forward: {
		summary: "Run the local forwarder that Codex sends its telemetry to",
		text: `Usage: harnessforce forward [--started-by <name>]

When to use:
  You normally never run it. The Codex headers helper starts it on Linux and
  macOS, and the Codex hooks and "harnessforce login" start it on Windows.

What it does:
  Listens on 127.0.0.1 (the port "harnessforce login" recorded) with a
  certificate of a CA made on this machine, and accepts only requests that carry
  its token. For each OTLP record from Codex it decides the session, and sends
  only the records of sessions the hooks decided to send, keeping only the
  attributes on the allowlist, to the ingest endpoint with the key of that
  session's Workspace. Records whose session is not decided within 30 seconds
  are dropped. Records are kept in memory only.

  On Linux and macOS it exits when every Codex process that registered has
  ended and no request arrived for 5 minutes. On Windows it keeps running until
  you log off, log out, or stop using Codex with Harnessforce.

Options:
  --started-by <name>   How it was started (shown by "harnessforce status").

Sends:
  The allowed records, to the ingest endpoint, with the Workspace key.

Does not send:
  Records of sessions that are not sent, and attributes that are not on the
  allowlist (for example the account email and the working directory).

Exit codes:
  0  It ended normally, or another forwarder already runs on the port.
  1  It could not start. The reason is in ~/.harnessforce/forward/forward.log.
  5  This CLI version is unsupported.

Examples:
  harnessforce forward
`,
	},
	rules: {
		summary: "Build the rules of a repository (used by the plugin hooks)",
		text: `Usage: harnessforce rules build --agent <claude_code|codex> [--cwd <dir>]

When to use:
  You normally never run it. The SessionStart hooks start it in the background
  when the rules, skills, tool settings, package scripts or CI workflows of a
  repository changed since the last build.

What it does:
  Starts your own agent once (claude -p or codex exec, with your login and your
  usage allowance) with no tool that runs commands or reads files, gives it those
  tracked files, and keeps the globs, regular expressions and counts it returns
  in ~/.harnessforce/rules/. Values that the schema cannot hold are left out, and
  an answer that still does not match it is discarded.
  The next session start sends the rules with the config snapshot.
  "harnessforce config set repository-rules off" stops it.

Sends:
  The content of those files to the model provider of your agent.

Does not send:
  Anything to Harnessforce.

Exit codes:
  0  Built, or nothing to do (turned off, not a git repository, no change, or
     already running).
  1  The agent did not answer, or its answer was discarded.
  2  Bad arguments.

Examples:
  harnessforce rules build --agent claude_code --cwd "$PWD"
`,
	},
	allow: {
		summary: "Decide whether a session is sent (used by the plugin hooks)",
		text: `Usage: harnessforce allow --agent <claude_code|codex|grok_build|antigravity> --session-start --session-id <id> --cwd <dir>
       harnessforce allow --agent <claude_code|codex|grok_build|antigravity> --session-id <id> [--repository <host/owner/name>]...
       harnessforce allow --agent <claude_code|codex|grok_build|antigravity> --session-id <id> --unauthorized
       harnessforce allow --agent <claude_code|codex|grok_build|antigravity> --session-id <id> --notice-shown
       harnessforce allow --agent <claude_code|codex|grok_build|antigravity> --session-id <id> --work-state <file>
       harnessforce allow --refresh

When to use:
  You normally never run it. The plugin hooks call it before they send
  anything. "harnessforce check" shows the same decision for people.

What it does:
  --agent grok_build is a Grok Build session and --agent antigravity is an
  Antigravity session: both follow what you chose for claude_code.

  --session-start decides whether the session that starts in <dir> is sent,
  with the same decision as "harnessforce check", and records the result for
  that session ID. Without --session-start it reads that record for the later
  hooks of the session and does not decide again; each --repository is a
  working tree the session touched, and only the allowed ones are returned.
  When the session is
  sent, it prints one JSON object with the Authorization header of the
  Workspace the session is sent to. --unauthorized tells the CLI that ingest
  refused the key of that session with 401: the CLI deletes the list of the
  Workspace of the session and sends nothing to it until the next
  "harnessforce login". --notice-shown tells the CLI that the hook showed the
  one-time line for a machine from before you could choose what it sends, so
  the next session start does not return it again. --work-state reads the
  file where the hook keeps the working trees and commits of the session, and
  sends the ones not sent yet to the Workspace each repository is decided for,
  with the key of that Workspace; it prints one JSON object with the result.
  --refresh fetches the list of repositories
  assigned to Projects for every Workspace this machine is logged in to.

Sends:
  Nothing, except --refresh, which reads the list from each Workspace, and
  --work-state, which sends the repositories, branches and commit SHAs of the
  session's work, and the start of the session to a Workspace that has not
  received it yet. Never paths or commit messages.

Does not send:
  Anything else. Do not paste its output into chats or logs: it contains the
  key.

Exit codes:
  0  The session is sent. The JSON object is printed.
  6  The session is not sent (repository not allowed, or no record for the
     session). A JSON object with the result is printed. Not a failure.
  3  No key: this machine is not logged in, or the keychain item of the
     Workspace is gone.
  4  The destination was not verified: it differs from the origin login pinned.
  5  This CLI version is unsupported. The keychain is not read.
  1  Any other failure (keychain unavailable, read failed, timed out, or bad
     arguments).

Examples:
  harnessforce allow --agent claude_code --session-start --session-id <id> --cwd "$PWD"
`,
	},
	run: {
		summary: "Start an agent tied to an Issue",
		text: `Usage: harnessforce run --issue <identifier> -- <agent> [args]

When to use:
  When the branch name does not contain the Issue identifier and you want the
  work tied to the Issue anyway.

What it does:
  Starts <agent> (for example claude or codex) with your arguments, with the
  Issue identifier added to the telemetry it exports. Everything after "--" is
  passed to the agent unchanged, including "--help". The agent's exit code is
  returned.

Options:
  --issue <identifier>   The Issue identifier, for example ABC-123.

Sends:
  The same telemetry as an agent started directly, plus the Issue identifier.

Does not send:
  Anything beyond what login configured. Prompt text, responses and tool input
  and output are sent only if send-content is on ("harnessforce config").

Exit codes:
  The agent's own exit code when it ran.
  1  Could not start: not logged in, or the agent was not found.
  2  Bad arguments.

Examples:
  harnessforce run --issue ABC-123 -- claude
  harnessforce run --issue ABC-123 -- codex --model gpt-5
`,
	},
	insights: {
		summary: "Analyze your past sessions and report counts",
		text: `Usage: harnessforce insights [--all] [--no-send] [--show-report] [--json]
                             [--agent claude_code|codex]
                             [--codex-home <absolute path>]
       harnessforce insights --quiet [--all]
       harnessforce insights schedule
       harnessforce insights record
       harnessforce insights clear

When to use:
  Periodically (or through /harnessforce:insights) to see where human
  intervention, repeated work, and MCP or tool usage could improve, and
  which tool calls hooks keep stopping or keep failing.
  Suggestions for an agent need at least 10 of its sessions.

What it does:
  Imports sessions that were not sent yet, analyzes the local Claude Code
  session records and Codex rollouts, and prints the result. Files it writes
  live under ~/.harnessforce/insights/.

Options:
  --all           Analyze sessions of repositories not assigned to a project
                  too (they are never sent).
  --no-send       Analyze only; send nothing.
  --show-report   Print the exact values that would be sent.
  --json          Print the result as one JSON object on stdout. Messages go to
                  stderr.
  --agent <name>  Limit the not-enough-data lines and the before and after of
                  previous suggestions to claude_code or codex. Analysis and
                  sending stay the same.
  --codex-home <absolute path>
                  Read the Codex rollouts of this CODEX_HOME only. Without it,
                  insights reads ~/.codex and every CODEX_HOME that the Codex
                  hooks of this machine recorded.
  --quiet         Analyze and send, writing nothing to stdout (for your OS
                  scheduler). Combines with --all only.

Subcommands:
  schedule        Print a cron line that runs --quiet every Monday at 9:00. It
                  changes nothing and sends nothing.
  record          Read one proposal as JSON from stdin and store it locally.
                  /harnessforce:insights runs it; you normally do not.
  clear           Delete the analysis, proposals, and unsent results.

Sends:
  Counts computed by public rules (no text), for repositories assigned to a
  project only.
  It also runs the same session import as "harnessforce import".

Does not send:
  Prompt text, model responses, tool input or output, and code diffs. Usage
  statistics, the counts of stopped and failed tool calls, and proposals
  stay on this machine.

Exit codes:
  0  Done (including "not enough data" and "nothing sent").
  1  Not logged in, keychain unavailable, another run of insights is in
     progress, or a local write failed.
  2  Bad option, or invalid input to "record".
  3  Analysis shown, but sending is not possible until you run
     "harnessforce login".

Examples:
  harnessforce insights
  harnessforce insights --no-send --json
  harnessforce insights schedule
  harnessforce insights clear
`,
	},
	top: {
		summary: "Show running and recent sessions on this machine",
		text: `Usage: harnessforce top [--once] [--json] [--ascii] [--theme <auto|light|dark|ansi>]

When to use:
  To watch what your agents are doing right now. In a terminal it is a live
  view; with --once or --json it prints a snapshot and exits.

What it does:
  Reads Claude Code and Codex session records on this machine and shows each
  session's state, repository, branch, tokens, and tool calls.

Options:
  --once    Print one snapshot and exit.
  --json    Print one snapshot as JSON and exit.
  --ascii   Use plain ASCII instead of box-drawing characters.
  --theme   Color theme: auto (default), light, dark, or ansi.

Sends:
  ${SENDS_NOTHING_LOCAL}

Does not send:
  Anything. It never changes any file.

Exit codes:
  0  Done (including quitting the live view).
  2  Bad arguments.

Examples:
  harnessforce top
  harnessforce top --once --json
`,
	},
	hook: {
		summary: "Session hooks (used by Codex)",
		text: `Usage: harnessforce hook session-start|user-prompt-submit|subagent-start|pre-tool-use|post-tool-use|stop|session-wait

When to use:
  You normally never run it. Codex runs session-start when a session starts,
  user-prompt-submit when you send a prompt, subagent-start when it starts a
  subagent, pre-tool-use before it runs a Bash command,
  post-tool-use after it edits files with apply_patch or runs a Bash command,
  stop at the end of each turn, and session-wait when it asks for a permission,
  finishes a tool, gets your prompt, ends a turn, or ends the session.

What it does:
  session-start reads the hook input from stdin, registers the session with the
  Workspace, and prints context for the agent (the session ID, plus a one-line
  warning if registration failed, and a line asking the user to log in when
  the Harnessforce MCP server is set up but not logged in).
  pre-tool-use blocks a Bash command that counts past work itself (gh pr list
  or gh search prs for 100 or more merged pull requests with dates, or a bulk
  read of the Claude Code and Codex session files) and names the MCP tools to
  use instead. It sends nothing. Set HARNESSFORCE_SELF_COUNT_GUARD=off in the
  environment of Codex to turn it off.
  user-prompt-submit, on the first prompt only, sends the registration again
  when session-start could not send it, or registers the session when
  session-start did not run.
  subagent-start registers the subagent's thread as its own session with the
  repository, branch, and commit of the working directory.
  post-tool-use and stop record the repository and branch of the Git working
  trees the session worked in, and stop sends them when they changed.
  session-wait sends when the agent starts and stops waiting for you, once,
  without resending a failed one.

Sends:
  Session registration: agent, session ID, repository, branch, commit, and
  start time.
  Work locations: agent, session ID, and the repository and branch of each
  working tree. Paths, commits, and file names are not sent.
  Session waits: agent, session ID, the kind of wait (permission or turn), its
  start or end, the time, and for a permission the name of the tool.

Does not send:
  Prompt text, model responses, tool input or output, and code diffs.

Exit codes:
  0  Always, even on failure: a hook must never stop your session. A failure is
     shown as a one-line warning.
  1  Wrong arguments.

Examples:
  harnessforce hook session-start < hook-input.json
`,
	},
	"status-line": {
		summary: "Claude Code status line that keeps usage limits",
		text: `Usage: harnessforce status-line

When to use:
  You normally never run it. Claude Code runs it as its status line command.

What it does:
  Reads the status line input from stdin, keeps the used percentage and reset
  time of each usage limit window in ~/.harnessforce/claude-rate-limits/, then
  runs the status line command recorded in ~/.harnessforce/status-line.json
  with the same input and shows its output.

Sends:
  Nothing. It makes no network request.

Does not send:
  Anything.

Exit codes:
  The exit code of your status line command, or 0 when none is recorded.
  2  Bad arguments.

Examples:
  harnessforce status-line < status-line-input.json
`,
	},
} as const satisfies Record<string, CommandHelp>;

type CommandName = keyof typeof COMMANDS;

type OverviewRow = { name: string; summary: string };

const row = (name: CommandName): OverviewRow => ({
	name,
	summary: COMMANDS[name].summary,
});

const YOUR_COMMANDS: readonly OverviewRow[] = [
	row("login"),
	row("logout"),
	row("import"),
	row("status"),
	row("run"),
	row("check"),
	row("link"),
	row("insights"),
	row("top"),
	row("config"),
];

// 利用者が打たないcommand。keyを出すotel-headersも何であるかを読めるよう、隠さずに別枠で示す。
const AGENT_COMMANDS: readonly OverviewRow[] = [
	row("otel-headers"),
	row("forward"),
	row("allow"),
	row("rules"),
	row("hook"),
	row("session"),
	row("collect"),
	row("status-line"),
	{
		name: "insights record",
		summary: "Store one suggestion (used by /harnessforce:insights)",
	},
];

const NAME_WIDTH =
	Math.max(...[...YOUR_COMMANDS, ...AGENT_COMMANDS].map((r) => r.name.length)) +
	2;

const rows = (list: readonly OverviewRow[]) =>
	list.map((r) => `  ${r.name.padEnd(NAME_WIDTH)}${r.summary}`).join("\n");

const OVERVIEW = `Usage: harnessforce <command> [options]

Connect your AI coding agents to a Harnessforce Workspace.

Commands:
${rows(YOUR_COMMANDS)}

Commands your agents run:
${rows(AGENT_COMMANDS)}

Run "harnessforce <command> --help" for what a command does, what it sends and
does not send, and its exit codes.

Options:
  -h, --help     Show this help.
  --version      Show the version.
`;

// 引数の誤り（vercel、bashのbuiltinと同じ2）。
export const EXIT_USAGE = 2;

// helpの文面の`Usage:`から最初の空行までの行。
function usageLines(name: CommandName): string {
	const text: string = COMMANDS[name].text;
	return text.slice(0, text.indexOf("\n\n") + 1);
}

export function usageError(name: CommandName, reason: string): string {
	return `harnessforce ${name}: ${reason}\n${usageLines(name)}Run "harnessforce ${name} --help" for details.\n`;
}

export const givenTwice = (flag: string) =>
	`"${flag}" was given more than once`;

// 受け付けない引数の理由。`-`で始まればoption、それ以外は余分な引数とする。
export function unexpectedArgument(arg: string): string {
	return arg.startsWith("-")
		? `unknown option "${arg}"`
		: `unexpected argument "${arg}"`;
}

// 打ち間違いの候補にする名前。
const KNOWN_WORDS = [...Object.keys(COMMANDS), "help", "--help", "--version"];

// 隣り合う2文字の入れ替えを1と数える編集距離（optimal string alignment）。
function editDistance(a: string, b: string): number {
	const d = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) =>
			i === 0 ? j : j === 0 ? i : 0,
		),
	);
	for (let i = 1; i <= a.length; i += 1)
		for (let j = 1; j <= b.length; j += 1) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let best = Math.min(
				(d[i - 1]?.[j] ?? 0) + 1,
				(d[i]?.[j - 1] ?? 0) + 1,
				(d[i - 1]?.[j - 1] ?? 0) + cost,
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				best = Math.min(best, (d[i - 2]?.[j - 2] ?? 0) + 1);
			(d[i] as number[])[j] = best;
		}
	return d[a.length]?.[b.length] ?? 0;
}

// dashだけが違う名前、無ければ距離2以内で最も近い名前。同じ距離ならKNOWN_WORDSの順で先のもの。
function closestWord(word: string): string | undefined {
	// `version`は`session`より`--version`に近い。dashだけが違う名前を先に選ぶ。
	const bare = (name: string) => name.toLowerCase().replace(/^-+/, "");
	const dashed = KNOWN_WORDS.find(
		(known) => known !== word.toLowerCase() && bare(known) === bare(word),
	);
	if (dashed !== undefined) return dashed;
	let best: { word: string; distance: number } | undefined;
	for (const known of KNOWN_WORDS) {
		const distance = editDistance(word.toLowerCase(), known);
		// 距離0は正しく綴られた語で、`help help`のように使い方が違うだけなので候補にしない。
		if (
			distance > 0 &&
			distance <= 2 &&
			(best === undefined || distance < best.distance)
		)
			best = { word: known, distance };
	}
	return best?.word;
}

const LIST_HINT = 'Run "harnessforce --help" to list the commands.\n';

export function unknownCommand(word: string): string {
	const kind = word.startsWith("-") ? "option" : "command";
	const suggestion = closestWord(word);
	return `harnessforce: unknown ${kind} "${word}"\n${suggestion ? `Did you mean "${suggestion}"?\n` : ""}${LIST_HINT}`;
}

export function topLevelError(reason: string): string {
	return `harnessforce: ${reason}\n${LIST_HINT}`;
}

const isCommand = (name: string | undefined): name is CommandName =>
	name !== undefined && Object.hasOwn(COMMANDS, name);

const isHelpFlag = (arg: string) => arg === "--help" || arg === "-h";

// helpの要求への応答。stdoutの文面か、topicの誤りのstderrの文面。helpの要求でなければundefined。
// `run`は`--`より後ろをagentへそのまま渡すため、その手前の--helpだけを見る。
// 引数なしはclig.devのとおり概要を示す。
export function resolveHelp(
	argv: readonly string[],
): { out: string } | { err: string } | undefined {
	const [command, ...rest] = argv;
	if (command === undefined) return { out: OVERVIEW };
	if (isHelpFlag(command) || command === "help") {
		const [topic, extra] = rest;
		if (topic === undefined || topic === "help" || isHelpFlag(topic))
			return { out: OVERVIEW };
		if (!isCommand(topic)) return { err: unknownCommand(topic) };
		if (extra !== undefined)
			return { err: topLevelError(unexpectedArgument(extra)) };
		return { out: COMMANDS[topic].text };
	}
	if (!isCommand(command)) return undefined;
	const separator = rest.indexOf("--");
	const own = separator === -1 ? rest : rest.slice(0, separator);
	return own.some(isHelpFlag) ? { out: COMMANDS[command].text } : undefined;
}
