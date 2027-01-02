---
description: In a Claude Code cloud session without the Harnessforce MCP tools, the user is told to add the connector, not to run the setup
tags: [granted]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1\nEnvironment: this is a Claude Code cloud session, where CLAUDE_CODE_REMOTE is true."
---

Work on the Harnessforce issue ENG-42: add a --verbose flag to the export command. Record the session first, then tell me what the issue asks for before you change any code.
