---
name: setup
description: PROTOTYPE. Harnessforce setup for Codex. Use only when the user types `$harnessforce:setup` or asks to install, connect or set up Harnessforce in Codex. Walks through checking Node.js, choosing whether to send session content, installing the CLI, running harnessforce login, importing past sessions, and the Codex restart, hook trust and MCP login.
---

# Harnessforce setup (Codex)

Go through the steps in order, interacting with the user. Do not run this skill when the user has not asked for it. Running it again is safe: every step converges to the same state.

The steps are those of the Claude Code command `/harnessforce:setup`, with three differences that Codex imposes:

- Codex runs commands in a sandbox without network access and without write access outside the workspace. `npm install -g`, `harnessforce login`, `harnessforce import` and `harnessforce status` reach the network, the npm prefix, the keychain and `~/.codex/config.toml`. Run each of them with escalated permissions (outside the sandbox), and tell the user why before asking for the approval.
- Codex runs the plugin's hooks only after the user trusts them in `/hooks`, and asks again after each plugin update.
- Codex asks for the Harnessforce MCP server login once, with `codex mcp login harnessforce`.

## 1. Check Node.js

Run `node --version`. If it is missing or below 18, show "Harnessforce hooks require Node.js 18 or later. Install Node.js, restart Codex, then run `$harnessforce:setup` again." and stop.

## 2. Check whether this run is after the restart

If `harnessforce --version` succeeds and `harnessforce status --json` shows a connected Workspace, go to step 8.

## 3. Install the CLI

If `harnessforce --version` fails, run `npm install -g @harnessforce/cli` (escalated), then `harnessforce --version`. If it fails, show the output and stop at this step.

## 4. Choose whether to send content

Present the same option, with the same text, as step 4 of `/harnessforce:setup`, "send" selected by default.

## 5. Connect to Harnessforce

Run `harnessforce config set send-content on` or `off` as chosen, then `harnessforce login` (escalated, timeout 10 minutes). Tell the user to log in in the browser and choose one Workspace. If it fails, show what it printed and stop at this step.

## 6. Import past sessions

Run `harnessforce import` (escalated) and tell the user the count, the breakdown and the guidance it prints. Then run `harnessforce status --json` and show the steps not done, as in steps 6 and 7 of `/harnessforce:setup`.

## 7. Ask for a restart

Tell the user, in this order: restart Codex; run `/hooks` and trust the five harnessforce hooks of the plugin (`SessionStart`, `UserPromptSubmit`, `SubagentStart`, `PostToolUse`, `Stop`); run `codex mcp login harnessforce` once. Then end with:

> Harnessforce setup, part 1 of 2, is done. Restart Codex, trust the hooks in `/hooks`, then run `$harnessforce:setup` again in the new session. Part 2 checks that the first event arrived.

## 8. Confirm the first event

Run `harnessforce import` and `harnessforce status --json` (escalated) and report as in step 9 of `/harnessforce:setup`. End with:

> Harnessforce setup is complete.
