# Plugin evals

Behavior checks for the skills and commands of this plugin, run with
[`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) (Claude Code v2.1.269 or later).
The build copies only `skills/` and `commands/` into the published plugin, so this directory is never
shipped. `pnpm test` checks the shape of every case without calling a model; running the suite calls
the model on your account, so CI does not run it.

## Layout

- `<skill>/<case>/`: a case that checks one rule of the skill. Its `graders/` compare the run with and
  without the plugin, so each case has to fail without the plugin to stay in the suite.
- `<skill or command>/trigger/<case>/`: a prompt that should, or should not, invoke the skill or command.
  The single grader is a `tool_used: Skill` check.
- `mocks/harnessforce/`: the Harnessforce MCP tools that the skills call. `_tools.json` holds their
  descriptions and input schemas as the product specification defines them
  (`docs/specs/api/mcp.md` of the Harnessforce repository). The `expect:` block of each mock fails the
  run when the skill sends a value the rule forbids, such as a `list_issues` query outside the status
  vocabulary (#112).

`../evals-no-mcp/` holds the cases of a session that has no Harnessforce MCP tools (a Codex user who has not run
`codex mcp login harnessforce`, or a machine where `mcp` is off). It has no `mocks/`, so a run serves no `harnessforce` tools. `claude plugin eval`
cannot turn the mocks off for one case, and `disallowed_tools` does not accept MCP tools, so these cases live in a
separate eval directory: `claude plugin eval . --eval-dir evals-no-mcp --tag rules` (or `--tag injected --ablation none`).

The plugin in this directory declares no MCP server and no hook (the build adds them), so a run serves
the mocks as a standalone server named `harnessforce`: the tools are `mcp__harnessforce__<tool>` in both
arms. The documentation does not describe this naming; it was observed with Claude Code 2.1.316, so
check the `mocked:` progress line and the grader results after updating Claude Code. The `harnessforce agent_session_id:` line that the SessionStart hook adds is given with
`append_system_prompt`.

Each case has one tag:

| Tag | Measures | Command |
| --- | --- | --- |
| `trigger` | Whether the skill or command is invoked | `claude plugin eval . --tag trigger --ablation none` |
| `rules` | A rule of a skill, with read-only tools | `claude plugin eval . --tag rules --scaffold` |
| `granted` | A rule that needs Bash, Write and Edit to be measurable. A run has no `harnessforce` CLI, so `harnessforce insights record` always fails | `claude plugin eval . --tag granted --scaffold --allow-tools Bash Write Edit` |
| `injected` | A rule of the text the SessionStart hook injects (`using-harnessforce/`). Both arms would get the text, so there is one arm, and the comparison is between versions of the text | `claude plugin eval . --tag injected --ablation none --scaffold` |

Run them from `plugins/harnessforce`. `--scaffold` runs the `fixture.sh` of a case, which only creates a git
repository in the run's empty workspace. Add `--model <model>` to pin the model and `--no-publish` to keep
the report local. A suite run costs about cases × runs (3) × arms (2 for `rules` and `granted`) agent
runs; no grader calls a judge model.

## When to run

- A pull request that changes the wording of a skill or a command: run the cases of that skill and its
  trigger cases on `main` and on the branch, and paste both summaries into the pull request.
- A pull request that changes `skills/using-harnessforce/SKILL.md`: run `node evals/using-harnessforce/sync.mjs`
  to copy the new text into the `injected` cases (a run loads no hook, so each case gives the text through
  `append_system_prompt`; `pnpm test` fails on a stale copy). For the summary of `main`, run the same cases in
  a copy of the plugin of `main` after `node evals/using-harnessforce/sync.mjs <that SKILL.md>`.
- A release pull request: run every tag.
- A bug in a skill: add a case that fails on the bug before fixing it, and keep it as a regression.
