---
name: import
description: Import your past sessions on this machine into Harnessforce and report how many were imported and why others were skipped. Use only when the user types $harnessforce:import.
---

# Import past sessions

`harnessforce import` sends a summary of each past session of the repositories connected to your Workspace, inside the import window. It sends no prompt text, responses, tool inputs or results, or code. It is safe to run again, because sessions that were already sent are skipped.

## 1. Check the CLI

Run `harnessforce --version` in the sandbox. If the command is not found, tell the user to run `$harnessforce:setup` and stop. Otherwise do the check below with the version it printed.

### CLI version this plugin needs

This plugin needs CLI 0.10.0 or later. If the version that `harnessforce --version` printed is lower than that, show the following line with the printed version in place of `<installed>`, do not update the CLI, and stop without running any other command. Whether to replace the installed CLI is the user's choice.

> Harnessforce plugin needs CLI 0.10.0 or later, but CLI <installed> is installed. Update it: `npm install -g @harnessforce/cli@latest`

## 2. Import

`harnessforce import` uses the network, the keychain and `~/.harnessforce`, which Codex's sandbox does not give. Tell the user in one sentence that it sends the summaries of past sessions and so runs outside the sandbox, then run it outside the sandbox (ask for escalated permissions):

```sh
harnessforce import
```

- If it reports that you are not logged in, tell the user to run `$harnessforce:setup` (it runs `harnessforce login`, which needs a browser) and stop.
- Show the imported count and the breakdown of skipped sessions with the next action, exactly as printed. Do not leave out the reason when nothing was imported.
