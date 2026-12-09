---
description: Without the harnessforce CLI and the Harnessforce MCP tools, the work is not recorded by other means and the user is told once to run the setup, with the Claude Code and the Codex commands
tags: [granted]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1"
---

Work on the Harnessforce issue ENG-42: add a --verbose flag to the export command. Record the session first, then tell me what the issue asks for before you change any code.
