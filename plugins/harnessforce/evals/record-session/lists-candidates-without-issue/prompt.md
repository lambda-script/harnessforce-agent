---
description: For work that commits changes without an Issue, harnessforce session candidates is run once with the session ID and 1 to 3 words, and no Session is registered before the user picks one (regression of issue 112, whose q and sort the CLI now builds). The run has no harnessforce CLI, so the command always fails
tags: [granted]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
append_system_prompt: "harnessforce agent_session_id: eval-session-1\nFor work that commits changes when no Issue is specified, follow \"When no Issue is specified\" in the Harnessforce record-session skill."
---

Rename the --quiet flag of the export command to --silent and commit the change.
