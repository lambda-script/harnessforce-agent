---
"@harnessforce/cli": minor
---

Read and write the OS keychain without a native module. The CLI no longer depends on `@napi-rs/keyring`: it uses
`/usr/bin/security` on macOS, Windows PowerShell (`CredReadW`, `CredWriteW`, `CredDeleteW`) on Windows, and on Linux
the Secret Service over D-Bus and `keyctl` (keyutils) for the kernel keyring. Keys saved by earlier versions are read
as they are, so you do not log in again. On macOS the first read of such a key may ask you once to allow `security`;
`harnessforce login`, `run`, `import` and `status` then save it again so later reads do not ask. On Linux without the
Secret Service, install keyutils for `keyctl`.
