---
name: help
description: List the harnessforce CLI commands and the $harnessforce:* skills in Codex, and say which one to use for what. Use only when the user types $harnessforce:help.
---

# Harnessforce help

Show the user this guide. To list the CLI commands with a one-line description each, run this in the sandbox:

```sh
harnessforce --help
```

If the command is not found, tell the user to run `$harnessforce:setup`. `harnessforce <command> --help` shows what a command does, what it sends and does not send, and its exit codes.

## Skills in a session

| Skill | What it does |
| --- | --- |
| `$harnessforce:setup` | Installs the CLI, connects to Harnessforce with `harnessforce login`, imports past sessions and confirms the first event. |
| `$harnessforce:status` | Shows whether this machine is connected, the setup steps that remain, and the sessions on this machine (read-only). |
| `$harnessforce:import` | Imports past sessions. |
| `$harnessforce:propose-improvements` | Analyzes your past sessions and proposes improvements. |

## Not wrapped

- `harnessforce login` opens a browser to log in and takes up to 5 minutes, so it is not wrapped as its own skill. `$harnessforce:setup` runs it for you.
- `harnessforce config set send-content on` or `off` turns sending the prompts, responses and tool input and output from this machine on or off. A machine with no preset sends nothing, unless it was set up before presets existed or managed settings ship a Workspace key. The preset chosen in `$harnessforce:setup` sets it (team sends them, metadata does not); to change it later, run it in a terminal and restart Claude Code and Codex. The choice stays when you log in again.
- `harnessforce logout` revokes this machine's login and removes the settings `harnessforce login` wrote. Run it in a terminal.
- `harnessforce top` without `--once` is an interactive view that needs a terminal. Run it in a terminal.
- `harnessforce run --issue <identifier> -- codex` starts an agent on an Issue as a new process, so a session cannot run it. Run it in a terminal; everything after `--` is passed to the agent unchanged (use `claude` instead of `codex` for Claude Code). It sets `HARNESSFORCE_ISSUE`, which ties the new session to the Issue. A running session cannot be tied to an Issue afterwards.
- `harnessforce otel-headers` and `harnessforce hook` are run by the agents, not by you.
