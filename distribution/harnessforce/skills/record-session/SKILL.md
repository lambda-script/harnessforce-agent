---
name: record-session
description: For work on a Harnessforce Issue (an identifier such as ENG-42), run the `harnessforce session` commands to register this session as a Session of the Issue and to close the Session when the work ends. Use it when you start work on an Issue, when the work commits changes and no Issue is named, and when you finish the work.
---

# Record work on a Harnessforce Issue

Record the work with the `harnessforce session` commands of the Harnessforce CLI, in a shell (the Bash tool in Claude Code; in Codex, the command needs the network and `~/.harnessforce`, so approve running it outside the sandbox). They use the login of `harnessforce login`, and work the same whether or not the Harnessforce MCP server is on. Use the Harnessforce MCP tools only when a command answers `organization_managed` (see "When the machine is managed by your organization").

Pass `--agent claude_code` in Claude Code and `--agent codex` in Codex. Add `--json` and read `result` from the one JSON object it prints.

## At the start of the work

1. Run `harnessforce session start --issue <identifier> --agent <agent> --agent-session-id <agent_session_id> --json`. Take `<agent_session_id>` from the line `harnessforce agent_session_id: <agent_session_id>` in the context; the Harnessforce hook adds it at session start. If there are several, use the last one added. Do not pass the repository, branch, or commit: the hook registers the same session and fills them in. Keep the returned `session_id` until the end. If the line is missing from the context, follow "When the session ID is missing" below.
2. If `result` is `started`, the Session is linked. If it is anything else, tell the user the `reason` as it is (and `next_command` when it is not null), and continue the work without recording. `issue_not_found` means the Workspace has no such Issue, and `issue_project_mismatch` means the Issue belongs to another Project than this repository.

If the user names the Issue in the middle of a session, the work on it starts then: run the command at that point. The Session links to the whole agent session, so the earlier work is included.

## When the session ID changes

- If the value of the last `harnessforce agent_session_id:` in the context differs from the value you passed to the previous `harnessforce session start` (for example after forking the conversation or running `/clear`), run `harnessforce session start` once more with the new value before continuing, and use the returned `session_id` for later `harnessforce session complete` calls.

## When no Issue is specified

Only when the work commits changes. Do nothing for research, answering questions, or conversations that only plan. Do not create an Issue: Issues are GitHub Issues.

1. If the current branch name contains an Issue identifier (a branch name `gh-<number>` is passed as `<owner>/<repo>#<number>` of the repository), run `harnessforce session start` with it. If `result` is `issue_not_found`, treat it as no identifier and go on to step 2.
2. Otherwise, ask the user once whether to link the work to an existing Issue. Pick 1 to 3 words from the summary of the work that are likely to appear in an Issue title, and run `harnessforce session candidates --agent-session-id <agent_session_id> <word>... --json` once. Show the `candidates` it returns (at most 5) and ask. If the user picks one, run `harnessforce session start` with that Issue. If there is no candidate or the user picks none, continue the work without recording.

Ask only once per `harnessforce agent_session_id:` value. When `candidates` answers `already_asked`, the user was already asked in this session: do not ask again. After a fork or `/clear` changes the value, you may ask again.

## At the end of the work

- Run `harnessforce session complete --session-id <session_id> --json` with the `session_id` that `harnessforce session start` returned.

## When the Session cannot be linked

- If `harnessforce session start` answers `forbidden` (a view-only role or a view-only Workspace) or `conflict` (this session belongs to another user), tell the user the reason as it is and continue the work. For that session ID, even if the user names another Issue later, do not run `harnessforce session start` again, do not run `harnessforce session complete`, and do not guess another session ID (a new value in the context after a fork or `/clear` is not a guess). The CLI also answers the same again without asking Harnessforce.
- If `harnessforce session complete` answers `forbidden` or `conflict`, tell the user the reason as it is, and do not run it again.
- If a command exits with 1 (not logged in, the login expired, or the network failed), tell the user what it printed once, and continue the work.
- If `harnessforce session candidates` or `harnessforce session start` answers any other `result` (for example this repository is not sent from this machine), tell the user its `reason` once and continue the work without recording. If a command rejects its arguments, fix them once; do not guess other values.

## When the CLI is missing

- First run `printenv CLAUDE_CODE_REMOTE`. If it prints `true`, this is a Claude Code cloud session, which has no CLI by design: do not ask the user to set one up. Do the same steps with the Harnessforce MCP tools, as in "When the machine is managed by your organization". If those tools are not available, do not use the message about a managed machine. In your final answer, quote this sentence exactly, including the URL: "This cloud session has no Harnessforce connector, so the Session cannot be recorded. Add the Harnessforce connector at claude.ai/customize/connectors, then start a new session". Then continue the work.
- Otherwise, if the shell answers that `harnessforce` is not found, do not record the work with other tools, shell commands, or HTTP requests, and do not show Issue candidates. Tell the user once: "The Harnessforce CLI is not installed, so the Session cannot be recorded. In Claude Code, run `/harnessforce:setup`. In Codex, run `$harnessforce:setup`". Then continue the work.

## When the machine is managed by your organization

- If a command answers `organization_managed`, this machine sends with a Workspace key your organization distributed, and the CLI does not record. Do the same steps with the Harnessforce MCP tools instead: `start_session` (input `issue_identifier`, `agent`, `agent_session_id`) and `get_issue` at the start, `list_issues` with `q` set to `-status:resolved,not_planned <word>` and `sort` set to `updated` for the candidates, and `complete_session` with the `session_id` at the end. The rules above about `forbidden`, `conflict`, and asking once apply as they are.
- If the Harnessforce MCP tools are not available either, tell the user once, word for word: "This machine is managed by your organization, and the Harnessforce MCP server is not connected, so the Session cannot be recorded. In Claude Code, run `/mcp` and sign in to harnessforce. In Codex, run `codex mcp login harnessforce`, then start a new session". Then continue the work.

## When the session ID is missing

- If the context has no `harnessforce agent_session_id:` line, do not guess and pass a session ID, and do not run `harnessforce session start` or `harnessforce session complete`. Tell the user once: "The Harnessforce hook is not running, so the Session cannot be recorded. In Claude Code, run `/harnessforce:setup`. In Codex, run `$harnessforce:setup`".

## What is not recorded

- Never pass prompts, code, or secrets to these commands. They send only the Issue identifier, the agent, and the session ID.
- Harnessforce does not record a Plan, a Decision, or a Definition of Done, and the `harnessforce session` commands do not create or edit Issues. Issues are GitHub Issues. Harnessforce shows the sessions, Pull Requests, and CI results linked to an Issue without any record from you.
