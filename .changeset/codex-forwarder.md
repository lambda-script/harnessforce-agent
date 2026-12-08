---
"@harnessforce/cli": minor
---

Codex telemetry goes through a local forwarder (`harnessforce forward`) on `127.0.0.1`. The forwarder decides the session of each record and sends only the sessions the hooks allowed, with only the listed attributes, using the key of the Workspace the session goes to. `harnessforce login` points the Codex `[otel]` exporters at the forwarder, and the Codex hooks and `harnessforce login` start it without registering anything with the OS. `harnessforce status` shows whether the forwarder is running. `harnessforce otel-headers --agent codex` is retired: it exits with code 3 and asks you to run `harnessforce login` again.
