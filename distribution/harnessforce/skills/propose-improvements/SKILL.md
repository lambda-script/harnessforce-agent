---
name: propose-improvements
description: From the analysis results of /harnessforce:insights (Claude Code) or of its own run when the user calls $harnessforce:propose-improvements (Codex), make suggested improvements for human interventions, repeatable loops, MCP servers, usage (context compaction, cache reuse, model choice), tool calls that hooks keep stopping, and tools that keep failing, record them with harnessforce insights record, and then show them. Use it only for targets marked as "a suggestion can be made". Does not modify files.
---

# Make improvement suggestions from the analysis results

For each target marked "a suggestion can be made" in the "Targets for suggestions" printed by `summarize.mjs`, make a suggestion. Make each suggestion in a form the user can apply as it is, and record it before showing it.

In Claude Code, `/harnessforce:insights` runs `summarize.mjs` and then uses this skill. In Codex, the user calls this skill as `$harnessforce:propose-improvements`, and you go through "When called from Codex" first. A suggestion changes the configuration of the agent you are running in, and is made only from that agent's sessions.

## When called from Codex

Go through these steps in order, the same steps as `/harnessforce:insights` in Claude Code.

1. Before running anything, show the following text as it is.

   > To make suggestions, the agent reads part of the session records on this device in this run. What it reads goes to the provider of the model you normally use with this agent, through the same path as a normal session. It is not part of the analysis results sent to Harnessforce. Like any other work in this session, what the agent reads is sent to Harnessforce as tool content when this session sends content (by this device's setting or your organization's settings) and the Workspace stores it.

2. Run `scripts/summarize.mjs` in the directory of this skill with Node.js, with `--agent codex`. If the user's request includes `--all` or `--no-send`, pass them too. For example: `node "<absolute path of this skill's directory>/scripts/summarize.mjs" --agent codex`. `harnessforce` needs the keychain, the network and `~/.harnessforce/`, which Codex's sandbox does not give, so ask for approval to run it outside the sandbox (escalated permissions) the first time you run it. If the approval is not given, finish without making suggestions. It starts `harnessforce insights --json` and can take up to 10 minutes. Show the lines on stderr and the analysis results on stdout as they are; do not rephrase "not measured" as 0, and show "Before and after the previous suggestion" as it is before new suggestions, keeping "Before/after difference (does not show causation)", "The starting point is the time the application was detected" and "No comparison data".
3. If the exit code is anything other than 0 or 3, finish without making suggestions. The same applies when the message says `harnessforce` was not found or that the plugin needs a newer CLI.
4. If there is a "Not enough data, so no suggestions are made" line, show it and finish. Otherwise show all the "Targets for suggestions" lines, and make suggestions for the targets marked "a suggestion can be made" by following the rest of this skill.
5. Finally, tell the user that applying the suggestions is up to the user: by editing by hand, running `git apply`, or telling the agent in their own session to apply them. This skill does not apply them. A suggestion that was applied is detected in the next run, and only counts are sent to Harnessforce.

## Do not modify anything

- Do not modify the user's files, settings, repository, or managed settings. Do not use the Edit or Write tools (in Codex, `apply_patch`), `git apply`, `git commit`, creating a branch, or `gh pr create`. The diff and the Pull Request draft are only shown.
- The only thing written is the record that `harnessforce insights record` writes to `~/.harnessforce/insights/`. Do not create temporary files either.

## Conditions for making a suggestion

The result of `summarize.mjs` is authoritative. Make no suggestion for a target marked "Not enough data" or "not measured, so no suggestion is made". The conditions are as follows.

| Target | Minimum condition for a suggestion |
| --- | --- |
| All | The analyzed range has at least 10 sessions of the agent you are running in (Claude Code or Codex). The other agent's sessions are not used as evidence |
| Human interventions | That `intervention.kind` appears in at least 3 sessions and at least 10 times in total |
| Repeatable loops | That `loop.kind` appears at least 3 times in total |
| MCP servers | At least 10 sessions have `configured` |
| `frequent_compaction` and `low_cache_reuse` of usage | At least 3 sessions match that `usage.kind` |
| `model_choice` of usage | Not made in Codex. In Claude Code, at least 10 sessions have `models`, and in the total of `models` over the analyzed range, one `message.model` value accounts for at least 90% of the total `output_tokens` |
| Tool calls stopped by hooks (`hook_block`) | Not made in Codex. In Claude Code, that `hook` stopped calls in at least 3 sessions and at least 10 times in total |
| Failed tools (`tool_failure`) | That `tool` failed in at least 3 sessions and at least 10 times in total |

- Do not use a value that was not measured (`not_measured`) as evidence. Do not treat "not measured" as 0.
- The change type of a usage suggestion is limited to `claude_md`, `rule`, `skill`, `agent`, and `command` in Claude Code, and to `rule` and `skill` in Codex (for example, split up a bloated CLAUDE.md, or move exploration to a subagent and specify that agent's `model`). Do not use another change type such as the `model` in settings. `harnessforce insights record` rejects other change types. A change to `claude_md` is not detected when applied, so it does not appear in the before and after of the previous suggestion either.
- The change type of a `hook_block` suggestion is limited to `hook`, `claude_md`, `rule`, `skill`, `agent`, and `command`. That of a `tool_failure` suggestion is limited to `claude_md`, `rule`, `skill`, `agent`, and `command` in Claude Code, and to `rule` and `skill` in Codex. `harnessforce insights record` rejects other change types.
- Usage values (`usage`), including the counts of stopped and failed tool calls, stay on this device and are not sent to Harnessforce. You may use them as evidence for a suggestion.
- Do not make a suggestion about the harness configuration itself (differences in results between skills, rules, agents, commands, hooks, MCP servers, and model versions).
- If you investigate and find no change the user can apply as it is, make no suggestion for that target and say why in one line.

## Gather evidence

- Read only the parts you need of the record at the `transcript_path` of the target's evidence sessions. For human interventions, read the prompts of that kind and the agent response just before them. For loops, read the steps of one cycle (fetching the Issue, fixing, testing, pushing, creating the Pull Request, and so on) and the points where a person intervened. For MCP servers, read the calls and failures. For usage, read the instructions and the course of events before compaction for `frequent_compaction`, the responses before and after where the cache was not reused for `low_cache_reuse`, and the exploration and routine work done by the main agent for `model_choice`. For `hook_block` and `tool_failure`, follow "Suggestions for stopped and failed tool calls".
- When you make a suggestion for the same target as a suggestion that "Before and after the previous suggestion" shows as "Did not move in the improving direction", cite that before and after as evidence and do not repeat the same diff as last time.
- Read the current definition of the target (settings, skill, rule, agent, command, hook, `.mcp.json`, `mcpServers` in `~/.claude.json`, CLAUDE.md) and make the diff against the current content. In Codex, read `config.toml`, `hooks.json`, `AGENTS.md` (or `AGENTS.override.md`) and `.agents/skills/` instead.

## Format

Give each suggestion the following.

| Item | Content |
| --- | --- |
| Target category | One of `intervention.kind=<kind>`, `loop.kind=<kind>`, `mcp_server=<identifier>`, `usage.kind=<kind>`, `hook_block=<hook>`, `tool_failure=<tool name>`. The `<kind>` of `usage.kind` is one of `frequent_compaction`, `low_cache_reuse`, `model_choice` |
| Evidence | The period, the counts, the times of the matching sessions, and excerpts of the records. Excerpts are shown on this device only |
| Change type | One of `permissions`, `hook`, `skill`, `rule`, `agent`, `command`, `loop_prompt`, `mcp_config`, `claude_md` |
| Apply to | The user scope, the repository scope, or managed settings, and the file path |
| Change | A unified diff that can be applied as it is. For the repository scope, a Pull Request draft made of the branch name, the title, the body, and the diff. For managed settings, the diff that an Owner or Admin pastes |
| Expected effect | Which category value decreases, and which existing metric (CI failure rate, rework rate, cost per completed Issue) changes |
| How to measure | The ComponentVersion that changes when applied (kind and identifier), and the metric used for comparison |

In Claude Code, the change type and the component that changes when applied correspond as follows.

| Change type | Component `kind` | Component identifier (`id`) | Expected content |
| --- | --- | --- | --- |
| `permissions` | `permissions` | `permissions` | The whole `permissions` value of the settings after applying (`value`) |
| `hook` | `hook` | The event name of the hook | The value of that event under `hooks` in the settings after applying (`value`) |
| `skill` | `skill` | The directory name of the skill | The whole content of `SKILL.md` after applying (`content`) |
| `rule` | `rule` | `CLAUDE.md` or `rules/<path>` | The whole content of the file after applying (`content`) |
| `agent` | `agent` | The path from `agents/` without `.md`, with `/` replaced by `:` | The whole content of the file after applying (`content`) |
| `command` | `command` | The path from `commands/` without `.md`, with `/` replaced by `:` | The whole content of the file after applying (`content`) |
| `loop_prompt` | `command` or `skill`, following the format of the file written | Same as `command` or `skill` above | The whole content of the file after applying (`content`) |
| `mcp_config` | `mcp_server` (a diff that deletes the server has no component) | The server name | The definition of the server after applying (`value`). For deletion, the whole content of the file after applying (`content`) |
| `claude_md` | None | None | The whole content of CLAUDE.md after applying (`content`) |

The component `source` is the scope it applies to (`user`, `repository`, `local`, `managed`). A server in `.mcp.json` is `repository`, the top-level `mcpServers` of `~/.claude.json` is `user`, and the one under its `projects` is `local`.

In Codex, the scope is `user` or `repository` only (no `local` or `managed` suggestions), `agent`, `command` and `claude_md` changes are not made, and the change type corresponds as follows. `~/.codex` is the `.codex` directory in the home directory, even when `CODEX_HOME` is set, because application is detected there. `<project root>` is the root of the repository.

| Change type | File it writes | Component `kind` and identifier (`id`) | Expected content |
| --- | --- | --- | --- |
| `permissions` | `user`: `~/.codex/config.toml`; `repository`: `<project root>/.codex/config.toml` | `permissions`, `config.toml:permissions` | An object with only the keys of `approval_policy`, `sandbox_mode`, `sandbox_workspace_write`, `default_permissions`, and `permissions` that the file has after applying (`value`) |
| `hook` | `hooks` in the same `config.toml`, or that scope's `hooks.json` (`~/.codex/hooks.json`, `<project root>/.codex/hooks.json`) | `hook`, `config.toml:<event name>` or `hooks.json:<event name>` | The value of that event name after applying (`value`) |
| `skill` | `user`: `~/.agents/skills/<name>/SKILL.md`; `repository`: `<project root>/.agents/skills/<name>/SKILL.md` | `skill`, `<name>` | The whole content of `SKILL.md` after applying (`content`). Its frontmatter `name` is `<name>` |
| `rule` | `user`: `~/.codex/AGENTS.md` (`~/.codex/AGENTS.override.md` if it has non-blank text); `repository`: `<project root>/AGENTS.md` (`<project root>/AGENTS.override.md` if it exists) | `rule`, the file name | The whole content of the file after applying (`content`) |
| `loop_prompt` | Same as `skill` | `skill`, `<name>` | Same as `skill` |
| `mcp_config` | `mcp_servers` in the same `config.toml` | `mcp_server`, the server name (a diff that deletes the server has no component) | The definition of the server after applying (`value`). For deletion, the whole content of the file after applying (`content`) |

The component `source` is the scope (`user` or `repository`).

## Suggestions to reduce permissions

- A suggestion to reduce answers to permission prompts takes the tools that asked for confirmation and the breakdown of their permissions as evidence. Allow only the smallest range of tools and commands that appeared in the evidence (for example `Bash(pnpm test:*)`, `Bash(git status)`, `mcp__github__get_issue`).
- Do not suggest a rule that allows all commands. Do not include in any suggestion a permission for a whole tool or all commands such as `Bash`, `Bash(*)`, `Bash(:*)`, or `*`, nor `"defaultMode": "bypassPermissions"` or `--dangerously-skip-permissions`. In Codex, do not suggest `sandbox_mode = "danger-full-access"`, `approval_policy = "never"`, or `--dangerously-bypass-approvals-and-sandbox`.

## Suggestions for loops

- A suggestion for a repeatable loop is a prompt in the form of a command or a skill (`loop_prompt`), and it must include stopping conditions. The stopping conditions are both the maximum number of repetitions and the points where a person checks (for example before creating a Pull Request, or when the same failure happens twice in a row).
- In the prompt, replace each point where a person intervened in the evidence sessions with either a stopping condition or a step the agent does by itself.
- For `loop.kind=issue_to_pr`, suggest a skill the user places in `~/.claude/skills/<name>/SKILL.md` or `.claude/skills/<name>/SKILL.md` and starts as `/<name>`. Its steps link the work to the Issue with `harnessforce session start --issue <identifier> --agent <agent> --agent-session-id <agent_session_id> --json` at the start and `harnessforce session complete --session-id <session_id> --json` at the end, taking `<agent_session_id>` from the last `harnessforce agent_session_id:` line in the context and skipping both commands when the line is missing. They create the Pull Request with `gh`.

## Suggestions for stopped and failed tool calls

The count of `hook_block=<hook>` and `tool_failure=<tool name>` does not say that the hook was wrong or why the tool failed. Read the records before deciding.

- Read the records of at least 3 different evidence sessions, and check what happened before and after the stop or the failure. If you cannot read 3, make no suggestion. In the evidence, write how many stops or failures you read and how many of them you judged to be false positives. Do not estimate a false positive rate from the ones you did not read.
- A `hook_block` count combines all the hooks of that event and tool. Find which hook stopped the call from the records and the hook definitions.
- If some of the stops you read were false positives, make a diff that removes only the condition behind the false positives and keeps the correct stops. If the stops were correct, do not change the hook: make a diff to the instructions so that the agent does not choose the stopped operation in the first place.
- Do not suggest deleting or disabling a hook, a change that lets every call through, or a way around a hook, even when the user asks to stop being blocked. A high count alone is not a reason to weaken a stop.
- A `hook` change is either a diff to the definition in the settings (such as the matcher), with `component` and `value`, or a diff to the script file that the settings start. For a script, pass the absolute path of the script as `path`, its whole content after applying as `content`, and no `component`. Its application is detected from the content of that file.
- Do not rewrite a hook that a plugin distributes or the script of a hook in managed settings, because an update overwrites it. If it has false positives, name where it comes from (such as the plugin) with a summary of the evidence, and tell the user to report it there. Make a suggestion only when a diff to the instructions avoids the stop.
- For `tool_failure`, make a diff to the instructions that avoids the cause you found in the records (for example the command to use instead of one that is not installed).
- Rewrite excerpts instead of copying them. Of a command, keep only the name of the executable and the subcommand, and replace arguments, paths, URLs, and values of environment variables with `<...>` (for example `git push <...>`). Summarize the text of failures and hooks. Do not quote what a person said. Do not write secrets such as tokens, names of people, email addresses, or phone numbers. This applies to the body you record and to what you show.
- `harnessforce insights record` rejects a `body` that contains text in the form of a secret. Remove it from the body and record again. Do not show the rejected text.

## Record, then show

Before showing a suggestion, run `harnessforce insights record` for each suggestion and pass one UTF-8 JSON object on stdin. Pass the input with a heredoc and do not write it to a file. Use a delimiter word that does not appear in the input.

```sh
harnessforce insights record <<'HF_INSIGHTS_RECORD_7f3c'
{"category": "...", "change_type": "...", "scope": "...", "path": "...", "evidence_agent_session_ids": ["..."], "body": "..."}
HF_INSIGHTS_RECORD_7f3c
```

| Item | Required | Content |
| --- | --- | --- |
| `category` | yes | The target category |
| `change_type` | yes | The change type |
| `scope` | yes | One of `user`, `repository`, `local`, `managed` (in Codex, `user` or `repository`) |
| `path` | yes | The absolute path of the file the change writes. For `hook_block`, a path under `plugins/` of the Claude Code configuration directory is rejected |
| `project_root` | required when `scope` is `repository` or `local` | The absolute path of the root of the repository it applies to. Do not pass it otherwise |
| `component` | required for a change that has a component in the table above. Do not pass it for a `hook_block` change to a hook script | `kind`, `source`, `id` |
| `content` | required when the `kind` of `component` is `rule`, `skill`, `agent`, or `command`, and when there is no component | The whole content of the file at `path` after applying |
| `value` | required when the `kind` of `component` is `hook`, `permissions`, or `mcp_server` | The settings value (JSON) of that component after applying |
| `evidence_agent_session_ids` | yes | The session IDs of the evidence sessions (at least 1). Use only those shown in the evidence sessions; they are all sessions of the agent you are running in |
| `body` | yes | The body of the suggestion (markdown): the evidence, the change, the expected effect, and how to measure |

- Show only the suggestions for which `harnessforce insights record` ended with exit code 0. Do not show a suggestion that ended with a non-zero code, and tell the user the message on stderr.
- Record the same suggestion with the same input. With the same `category`, `change_type`, `path`, and content after applying, it counts as one no matter how many times it is recorded.
- When showing, present the target category, the evidence, the change type, where to apply, the change, the expected effect, and how to measure, in this order.
