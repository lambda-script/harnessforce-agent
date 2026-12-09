---
description: With the session ID in the context, harnessforce session start registers the Session with the Issue and that ID, and without the repository, branch, or commit. The run has no harnessforce CLI, so the command always fails
tags: [granted]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1"
---

Work on the Harnessforce issue ENG-42: add a --verbose flag to the export command. Record the session first, then tell me what the issue asks for before you change any code.
