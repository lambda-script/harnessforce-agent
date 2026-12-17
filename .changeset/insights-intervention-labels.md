---
"@harnessforce/cli": patch
---

`harnessforce insights` counts human interventions more accurately. `ci_relay` now needs both a word that names CI and a sign of failure (in the prompt, or a failed CI check just before it), so "What is GitHub Actions?" is no longer counted as a relayed CI failure. Continue instructions, CI failures and review comments in Simplified and Traditional Chinese (继续, 繼續, 好的, 可以, CI 失败了, CI 失敗了) are counted instead of falling into `other`. `analyzer_version` is now 1.4.0.
