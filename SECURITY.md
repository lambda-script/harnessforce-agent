# Security policy

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a vulnerability.

Report it privately through GitHub Security Advisories:
[Report a vulnerability](https://github.com/lambda-script/harnessforce-agent/security/advisories/new)
(the **Security** tab of this repository, then **Report a vulnerability**).

Please include:

- The affected package (`@harnessforce/cli`, `@harnessforce/semconv` or the `harnessforce` plugin) and
  version or commit.
- What an attacker can do, and the steps or a proof of concept to reproduce it.
- Your operating system and Node.js version, if relevant.

We will acknowledge the report, keep you informed while we investigate and fix it, and credit you in
the advisory unless you prefer otherwise.

## Supported versions

Only the latest release of each package, and the `main` branch, receive security fixes.

Run `@harnessforce/cli` and the plugin hook on a patched Node.js: 22.24.0 or later 22.x, 24.24.0 or later 24.x, or
26.15.1 or later. They parse JSON from the agent and from the server, and earlier versions have unfixed security issues
(for example CVE-2026-143945, a memory corruption in `JSON.parse` in 26.x before 26.15.1). `harnessforce status` and the
SessionStart warning tell you when the Node.js in use is older.

## Scope

This repository contains the code that runs on a developer's machine. Issues of particular interest
include:

- A key or token (the Workspace ingest key, the user ingest key or the API token) leaking to a
  destination other than the one pinned by `harnessforce login`, to a plain file, or to the agent's environment.
  A plaintext user ingest key that an earlier version of `harnessforce login` wrote into Codex's `config.toml`
  is removed when you run `harnessforce login` again.
- Prompts, responses, tool inputs or outputs being sent anywhere other than the pinned destination, from a machine
  that chose the metadata preset or has no preset (unless managed settings turn them on or ship a Workspace key, or the
  machine was set up before presets existed), or after
  `harnessforce config set send-content off` or managed settings stopped them, and file contents being sent anywhere.
  Codex emits tool arguments and output whatever that setting says; the local forwarder must remove them before
  sending after `off`, so them leaving the machine then is in scope, Codex emitting them is not.
- A repository's `.claude/settings.json` or other untrusted input changing where keys are sent, or
  making `harnessforce` or the plugin hook run unintended commands.

What a machine sends by default depends on the preset it chose. These are the values the CLI uses (generated from the
code; a machine with no preset chosen sends nothing unless managed settings ship a Workspace key or it was set up before
presets existed):

<!-- defaults-table:begin -->
| Setting | No preset chosen | `metadata` preset | `team` preset |
| --- | --- | --- | --- |
| `send-content` | off | off | on |
| `send-recordings` | off | off | on |
| `mcp` | off | off | on |
| `session-context` | full | minimal | full |
| `require-link` | on | on | off |
| `omit-config-and-usage` | on | off | off |
| `repository-rules` | on | off | on |
| `plugin-auto-update` | on | off | on |
<!-- defaults-table:end -->

On a machine that sends the config snapshot, `repository-rules` lets the SessionStart hooks run `harnessforce rules build` when the rules or tool settings of a
repository change. It starts your own agent once, with your login and usage allowance and with no tool that runs commands or reads files, gives it those
tracked files (so their content reaches your agent's model provider, not Harnessforce), and sends only the globs,
regular expressions, counts and identifiers it returns, with the config snapshot.
`harnessforce config set repository-rules off` stops it.
