---
name: status
description: Show whether this machine is connected to Harnessforce, the setup steps that remain, and the running and recent agent sessions on this machine. Use only when the user types $harnessforce:status.
---

# Harnessforce status

This skill only reads. It changes no file, setting or Workspace data. It sends read requests to Harnessforce and nothing else.

`harnessforce status` and `harnessforce top` use the network, the keychain and `~/.harnessforce`, which Codex's sandbox does not give. Run each of them outside the sandbox (ask for escalated permissions), and before asking, tell the user in one sentence what it reads and why it runs outside the sandbox. Run `harnessforce --version` in the sandbox.

## 1. Check the CLI

Run `harnessforce --version`. If the command is not found, tell the user to run `$harnessforce:setup` and stop. Otherwise do the check below with the version it printed.

### CLI version this plugin needs

This plugin needs CLI 0.12.0 or later. If the version that `harnessforce --version` printed is lower than that, show the following line with the printed version in place of `<installed>`, do not update the CLI, and stop without running any other command. Whether to replace the installed CLI is the user's choice.

> Harnessforce plugin needs CLI 0.12.0 or later, but CLI <installed> is installed. Update it: `npm install -g @harnessforce/cli@latest`

## 2. Read the connection status

Run this once:

```sh
harnessforce status
```

Show its output to the user as is: the Workspace and your role, each setup step (done, to do with its URL, or `?` when it cannot be read), whether this repository is assigned to a project, and any agent that is older than the Harnessforce hooks support. If it fails, show its output as is and continue with step 3: the sessions on this machine can be read without a connection.

## 3. Take a snapshot of the sessions

Run this once. It prints one snapshot as JSON and exits, so it does not open the interactive view.

```sh
harnessforce top --once --json
```

If it fails, show its output as is and stop.

Summarize the snapshot for the user in a few lines: how many sessions are running, which agent and repository each belongs to, and any recent sessions that ended. Report only values that are in the JSON. Do not guess a value that is missing, and do not turn a missing value into 0.

## 4. Point to the live view

The interactive view needs a terminal, so this skill does not start it. Tell the user to run `harnessforce top` in a terminal when they want the live view.
