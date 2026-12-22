---
"@harnessforce/cli": minor
"@harnessforce/claude-code-plugin": minor
---

Each Claude Code turn now carries how much of your usage limits you have used and when each limit resets. `harnessforce login` wraps your Claude Code status line to read them, without changing what it shows; `harnessforce login --usage-limits off` leaves the limits out.
