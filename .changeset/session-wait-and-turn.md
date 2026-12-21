---
"@harnessforce/semconv": minor
---

Add `SessionWaitSchema` (`session-wait`) and `SessionTurnSchema` (`session-turn`) to `SCHEMAS`. A session wait is the
start or end of a time the agent waits for a person (`kind` `permission` or `turn`, `edge` `start` or `end`), and only a
permission start may carry `tool_name`. A session turn is what one turn ended with: the context used and its window, up
to 20 compactions, up to 100 attachments by kind and size, and up to 4 usage limit windows. Neither carries a prompt, a
response, a command, a path, a file name or the input of a tool.
