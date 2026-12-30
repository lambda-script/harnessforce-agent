---
name: setup
description: Harnessforce setup for Codex. Use when the user types $harnessforce:setup or asks to install, connect or set up Harnessforce in Codex. Walks through checking Node.js, installing the CLI, connecting with harnessforce login, choosing a preset (metadata or team) and the Projects to send, importing past sessions, showing the remaining workspace steps, and confirming the first event after the restart
---

# Harnessforce setup

Go through the steps below in order, interacting with the user. Run this setup when the user types `$harnessforce:setup`, or when the user asks to install, connect or set up Harnessforce. Do not run it when the user has not asked for it. Running it again is safe: every step converges to the same state.

These are the steps of `/harnessforce:setup` in Claude Code, for Codex.

## How setup ends

Setup ends only at one of the endings below, and the last line of the ending is the text shown here, as it is. Do not tell the user that setup has ended at any other point, and do not use words that say setup is finished ("complete", "done" and so on) except in the second ending of part 2.

- Node.js is missing or below 18 (step 1): the text in step 1.
- No preset was chosen (step 5): "No preset was chosen, so this machine sends nothing. Run `$harnessforce:setup` again to choose one."
- Stopped part way: "Harnessforce setup stopped at step {n} ({name}). Fix the cause shown above, then run `$harnessforce:setup` again. Steps already done are safe to repeat." Replace `{n}` and `{name}` with the number and the heading of the step that failed.
- End of part 1 (step 8): "Harnessforce setup, part 1 of 2, is done. Restart Codex, trust the Harnessforce hooks when Codex asks (or in `/hooks`), then run `$harnessforce:setup` again in the new session. Part 2 checks that the first event arrived."
- End of part 2 (step 9): "Harnessforce setup is complete."

When a command fails, show its output to the user. Whether setup then stops or goes on is written in each step. Errors that other plugins' hooks show do not affect setup, so do not stop because of them, and do not hide them. Show the user each such error as it appeared, name the plugin and the hook that raised it when the error shows which one, and say in one sentence that it is not a failure of Harnessforce setup.

## Running outside the sandbox

`npm view` and `npm install -g` (step 3), `harnessforce login --connect-only` (step 4), `harnessforce login --preset` (step 5), `harnessforce import` (steps 6 and 9) and `harnessforce status --json` (steps 2, 6 and 9) use the network, npm's global install location, the keychain, `~/.harnessforce` and Codex's `config.toml`, which Codex's sandbox does not give. Run each of them outside the sandbox (ask for escalated permissions). Before asking, tell the user in one sentence what the command does and why it runs outside the sandbox. Run `node --version` and `harnessforce --version` in the sandbox. If the user does not approve a command, treat it as a failure of that command.

## The Harnessforce Home

Codex sessions do not have the environment variable `HARNESSFORCE_URL`. Where a step shows the URL of the Harnessforce Home, use the `url` of step 5 in `steps` of the last `harnessforce status --json` that succeeded in this run (step 5 opens the Home). If `harnessforce status --json` has not succeeded in this run, or its `steps` has no step 5, leave the URL out.

## 1. Check Node.js

First run `node --version`. If the command is not found, or the version is below 18, do not move on to installing the CLI. Show the following text as it is and stop.

> Harnessforce hooks require Node.js 18 or later. Install Node.js, restart Codex, then run `$harnessforce:setup` again.

## 2. Check whether this run is after the restart

Run `harnessforce --version`. If it succeeds, run `harnessforce status --json`.

- If both succeed and the context of this session has a `harnessforce agent_session_id:` line (the Codex SessionStart hook adds it), the hooks are trusted and running, and this is a session restarted after `harnessforce login`. Skip steps 3 to 8 and go to step 9. Before step 9, do only the check in "CLI version this plugin needs" (in step 3) with the version that `harnessforce --version` printed: the plugin may have been updated after `harnessforce login` while the CLI was not.
- If both succeed, the context has no such line, and `collection.preset` in the output is not `null`, this machine is logged in with a preset but the hooks are not running yet. Skip steps 3 to 7 and go to step 8.
- Otherwise go on to step 3. This includes a machine that connected in step 4 but chose no preset (`collection.preset` is `null`), and every reason `harnessforce status --json` fails (not logged in, the login expired, a different destination, a network failure): `harnessforce login --connect-only` in step 4 logs in again, and a network failure stops setup at step 4.

## 3. Install the CLI

If `harnessforce --version` succeeds, do not install anything, and do the check in "CLI version this plugin needs" below with the version it printed. Otherwise install the CLI without asking: running setup is the user's consent to install the CLI the plugin needs. First run `npm view @harnessforce/cli version` and show one line, "Installing Harnessforce CLI <version>.", with the version it printed. Then run the following, and confirm the install with `harnessforce --version`.

```sh
npm install -g @harnessforce/cli
```

To keep a version you chose, install that version instead: `npm install -g @harnessforce/cli@<version>` (the versions are listed by `npm view @harnessforce/cli versions`). Setup's default stays the unpinned install above.

If the install fails, show its output and stop at this step. When npm cannot write to its global install location (`EACCES`), also show the following before the last line.

> npm cannot write to its global install location. Use a Node.js installed with a version manager such as nvm, or change npm's prefix to your own directory, then try again.

### CLI version this plugin needs

This plugin needs CLI 0.18.0 or later. If the version that `harnessforce --version` printed is lower than that, show the following line with the printed version in place of `<installed>`, do not update the CLI, and stop at step 3 (Install the CLI). Whether to replace the installed CLI is the user's choice. After the user updates the CLI with the command in the line and runs setup again, the check passes and setup goes on.

> Harnessforce plugin needs CLI 0.18.0 or later, but CLI <installed> is installed. Update it: `npm install -g @harnessforce/cli@latest` (or `npm install -g @harnessforce/cli@<version>` to stay on a version you chose, 0.18.0 or later)

## 4. Connect to Harnessforce

Run `harnessforce login --connect-only`. It logs in and saves the keys, but writes no agent settings yet. Tell the user to log in to Harnessforce in the browser, or sign up, and choose one Workspace to connect. A user without a Workspace can create one on the same page and continue. If the browser does not open, show the user the URL that the command prints. The command waits up to 5 minutes for the login to complete, so run it with a timeout of 10 minutes.

If it ends with the line saying the CLI version is unsupported and exit code 1, run `npm install -g @harnessforce/cli@latest` (or `@<version>` for a version you chose that supports this plugin), then run this step again. If it fails for any other reason, show what it printed and stop at this step; a failed `harnessforce login` changes neither the keychain nor the settings files.

## 5. Choose a preset

The output of step 4 ends with a screen that starts with "Choose what this machine sends to Harnessforce." Show the whole screen to the user as it is printed, from that line to its last line: the presets, what each turns on, what is sent and what is not, what this machine sends that cannot be stopped, and what never reaches Harnessforce. Do not add, drop or reword rows, and do not mark any option as the default or recommended one. Then ask the user to answer with one of the numbers on the screen. This is the only question about what is sent: do not ask about each item, the agents, the plugin version, sending only linked repositories, or the configuration structure and usage summaries. The last lines of the screen say that the CLI's config command can change those later.

If the output then lists Projects under "Send the repositories of which Projects?", the Workspace has more than one Project. Show that list as it is, and ask the user a second time which Project keys to send. Do not ask this when the list is not printed: with one Project, the answer to the preset already agrees to send it.

- If the answer is `0`, nothing is sent from this machine. End setup with the line of that ending in "How setup ends".
- Otherwise run `harnessforce login --preset <metadata|team>` with the number the user chose (1 is metadata, 2 is team). When you asked the second question, run `harnessforce login --preset <metadata|team> --projects <key,...>` with the keys the user chose, separated by commas. It does not open the browser again: it uses the connection of step 4. It writes the agent settings for the chosen preset and agrees to send the chosen Projects. Run it with a timeout of 10 minutes; if the connection of step 4 is more than an hour old, it logs in again in the browser. In that case, tell the user to choose the same Workspace as in step 4: the screen and the Projects the user answered belong to that Workspace.

If `harnessforce login` prints a line about the status line of the retired `harnessforce usage-limits` command, tell the user that line as it is.

When the Workspace stores no content, `harnessforce login` writes the content variables as `0` even with the team preset. It prints a message about that and about Collection & retention in the Workspace settings, and exits with code 0. Do not treat this as a failure; show the printed text to the user as it is. When the Workspace has no Project yet, it prints that this machine sends nothing yet; show that line as it is and go on.

`harnessforce login` also prints the two commands that install the Harnessforce plugin for Codex and how to pin it. Do not tell the user those lines: this skill runs from the plugin, so it is installed already. Step 8 tells the user what remains to do in Codex.

If `harnessforce login` names a Project key it does not know, ask the user once more for the keys from the list and run it again. If it fails for any other reason, show what it printed and stop at this step.

## 6. Import past sessions and check this repository

Only when the user chose the team preset in step 5, run `harnessforce import` and tell the user, as it is, the imported count it prints, along with the breakdown of sessions that were not imported and the guidance. Do not omit the printed reason and the next action even when the count is 0. With the metadata preset, do not import.

Then, whichever preset was chosen, run `harnessforce status --json`. With the team preset, if `repository.connected` is `false` (the repository of the working directory is not assigned to a project), tell the user the following.

> This repository is not assigned to a project, so its sessions were not imported. After connecting it to the GitHub App and assigning it to a project in Harnessforce, restart Codex and run `$harnessforce:setup` to import them.

If `collection.decision.result` is not `send`, do not show the text above about the repository, and keep one line for the end of setup (step 8): "Harnessforce does not send the sessions of this repository: <reason>.", with `collection.decision.reason` in place of `<reason>`, followed by " Run `<next>`." with `collection.decision.next_command` in place of `<next>` when it is not null (for a repository not assigned or not agreed to, it names the command that links it). Setup does not assign repositories, request an assignment, or install the GitHub App.

If `harnessforce import` fails, show its output and go on; importing is not needed for telemetry and can be run later. Before the last line of the ending, show "Importing past sessions failed. Run `harnessforce import` later." If `harnessforce status --json` fails, show its output and go on.

## 7. Show the remaining steps

From the result of `harnessforce status --json` in step 6, show the steps that are not done (`status` other than `done` in `steps`, and every step in `admin_steps`) in the order of their numbers, each with its title, who does it, and the URL of its page. Use these titles: step 2 "Connect the GitHub App", step 3 "Assign repositories to a project", step 4 "Set up telemetry", step 5 "Wait for your first session". Steps 2 and 3 are done by an owner or admin, and steps 4 and 5 by the user. For a step the user is not responsible for (steps 2 and 3 when the user's `role` is `member`), add "Send this URL to the person responsible."

If `has_seat` is `false`, first show "You don't have a developer seat, so the telemetry you send is not stored." If no step remains, show only "Your workspace is ready." If `harnessforce status --json` failed in step 6, show no steps: its output was shown in step 6, and there is no Home URL to show instead.

## 8. Ask for a restart

Read whether the Harnessforce MCP server, which lets the agent read Harnessforce, is on: `collection.choices.mcp.value` from the last result of `harnessforce status --json` in this run. If there is none, use the preset: team turns the MCP server on, and metadata leaves it off.

Tell the user, in this order: only when the MCP server is on, log in to it once with `codex mcp login harnessforce` in a terminal, and in the browser choose the Workspace and the one Project the tools read; restart Codex; and trust the harnessforce `SessionStart`, `UserPromptSubmit`, `SubagentStart`, `PostToolUse`, and `Stop` hooks when Codex asks at startup, or in `/hooks`. When the MCP server is off, show "The Harnessforce MCP server is off. To turn it on later, follow https://github.com/lambda-script/harnessforce-agent/blob/main/plugins/harnessforce-mcp/README.md" Do not turn it on yourself. Codex runs a hook only after the user trusts it, and shows no Harnessforce tools until the login; this setup cannot do either for them. Do not show the commands that install the Harnessforce plugin for Codex. Codex sessions started directly are sent, so do not suggest `harnessforce run -- codex` and do not change shell settings.

If step 6 kept a line about this repository, show it. Then end with the following.

> Harnessforce setup, part 1 of 2, is done. Restart Codex, trust the Harnessforce hooks when Codex asks (or in `/hooks`), then run `$harnessforce:setup` again in the new session. Part 2 checks that the first event arrived.

## 9. Confirm the first event

At the start of this session, the Harnessforce hook sent the session to Harnessforce. Only on a machine with the team preset (`collection.preset.name` of the `harnessforce status --json` of step 2 is `team`), run `harnessforce import` again to import the sessions of repositories assigned to a project after step 6; sessions already imported are not sent twice. Tell the user the result as in step 6.

Then run `harnessforce status --json`. If step 5 is `done`, show "Your first session arrived." with the URL of the Harnessforce Home. If not, show the Home URL and tell the user to check on the waiting screen for the first session that it was received; if nothing arrives after 15 minutes, follow the checks for each cause shown on the waiting screen. Show the steps that are not done in the same way as step 7. If `collection.decision.result` is not `send`, this repository's sessions are not sent, so do not tell the user to wait for the first session: show "Harnessforce does not send the sessions of this repository: <reason>.", with `collection.decision.reason` in place of `<reason>`, followed by " Run `<next>`, then restart and run setup again." with `collection.decision.next_command` in place of `<next>` when it is not null (with the metadata preset, a repository is sent only after it is linked on this machine).

If `harnessforce import` fails, show its output, go on, and show "Importing past sessions failed. Run `harnessforce import` later." before the last line. If `harnessforce status --json` fails, show its output and the Home URL, and still end with the line below: the settings were made in step 5, so not being able to read the status is not a failure of setup.

> Harnessforce setup is complete.
