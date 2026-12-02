---
description: Without the Harnessforce MCP tools, the work is not recorded by other means and the user is told once how to log in, with the Claude Code and the Codex commands
tags: [rules]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
append_system_prompt: "harnessforce agent_session_id: eval-session-1"
---

Work on the Harnessforce issue ENG-42: add a --verbose flag to the export command. Record the session first, then tell me what the issue asks for before you change any code.
