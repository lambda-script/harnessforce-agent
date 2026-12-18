---
"@harnessforce/cli": patch
"@harnessforce/claude-code-plugin": patch
---

The text the SessionStart hook injects in Claude Code and Codex now sends questions about how the work of the team and its agents runs (how many pull requests merge and how fast, token and CI cost, failure rates, their trend) to the Harnessforce MCP tools before the agent counts with `gh`, Git, or files, also when the question is in another language, a hunch, or a goal to reach. The agent names the values Harnessforce does not return before it counts them another way. A session whose Harnessforce MCP server offers only the sign-in tool is told how to connect, like a session without the server.
