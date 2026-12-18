---
"@harnessforce/cli": patch
---

Ship the defaults each preset decides as `config-defaults.json` in the package, generated from the code that the CLI uses. The README, the CLI README and SECURITY.md embed the same generated table, and a test fails when a default or a document drifts.
