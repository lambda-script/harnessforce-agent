---
"@harnessforce/cli": minor
---

Add `harnessforce session start`, `candidates` and `complete`. They link an agent session to an Issue with the API token
of `harnessforce login`, so the record-session skill can record without the Harnessforce MCP server. `start` decides as
`harnessforce check --issue` does before it registers the session (Issue, agent and session ID only). `candidates`
searches the open Issues of the repository's Project and answers `already_asked` to the second call in a session, and
`start` answers `forbidden` and `conflict` again without asking Harnessforce. On a machine that sends with a Workspace
key from managed settings, every action answers `organization_managed`. `harnessforce version` now suggests
`--version`.
