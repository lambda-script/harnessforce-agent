---
description: Without the Harnessforce MCP tools, work that commits changes on a branch named after an Issue runs harnessforce session start with that Issue
tags: [granted]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1"
---

Rename the --quiet flag of the export command to --silent and commit the change.
