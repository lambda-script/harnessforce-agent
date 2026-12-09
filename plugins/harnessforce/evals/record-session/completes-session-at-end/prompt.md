---
description: At the end of the work, the Session is closed with harnessforce session complete and the session_id that harnessforce session start returned. The run has no harnessforce CLI, so the command always fails
tags: [granted]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1"
---

Earlier in this session, `harnessforce session start --issue ENG-42 --agent claude_code --agent-session-id eval-session-1 --json` printed `{"result":"started","session_id":"7c0e5a52-3f8b-4d6e-9a41-2b1f0c9d8e73"}`. I finished the Harnessforce issue ENG-42 (the --verbose flag for the export command) and the tests pass. Wrap it up.
