# cloud 環境の実測 (recheck3)

## 1. setup script の試走

`/root/cloud-setup.sh` を、依存の install より前に root として `time bash /root/cloud-setup.sh` で実行した。

| 項目 | 結果 |
| --- | --- |
| 終了 code | 0 |
| 経過時間 | real 20.203s / user 13.411s / sys 5.300s |
| stderr | `setup:` で始まる行は 0 行（time の出力だけ） |

`ls /root/.cache/ms-playwright`:

```
chromium-1217
chromium_headless_shell-1217
ffmpeg-1011
```

`ls /root/.local/share/pnpm/.tools/pnpm/`:

```
12.30.1
12.30.1_tmp_1483
```

各版の `node_modules/pnpm/pnpm` の先頭 4 byte（`head -c 4 <path> | od -c | head -1`）:

| path | 結果 |
| --- | --- |
| `12.30.1/node_modules/pnpm/pnpm` | `0000000 177   E   L   F`（native binary） |
| `12.30.1_tmp_1483/node_modules/pnpm/pnpm` | `0000000 177   E   L   F`（native binary） |

`12.30.1_tmp_1483` は pnpm が版を取る途中の一時 directory が残ったもので、この script が作ったものかは未確認。

## 2. 検査（cwd は repository）

| command | 終了 code | 経過秒 |
| --- | --- | --- |
| `CI=1 pnpm install --frozen-lockfile` | 0 | 4 |
| `pnpm lint` | 0 | 3 |
| `pnpm typecheck` | 0 | 3 |
| `pnpm test` | 1 | 48 |

`pnpm test` は 8 task 中 7 成功、`@harnessforce/cli#test` だけ失敗（4 failed / 2406 passed / 7 skipped、4 file 失敗 / 112 file 成功）。他の package（root 765、test-support 7、semconv 329、agent-core 416）は全て通った。

落ちた test と最初の error の行:

| test | error |
| --- | --- |
| `test/import/sessions.test.ts` > scanSessions > counts unreadable files as skipped | `AssertionError: expected { sessions: [ { …(8) } ], …(3) } to match object { skippedLines: +0, skippedFiles: 1 }` |
| `test/import/transcript.test.ts` > parseTranscript > reports a file it cannot open as unreadable | `AssertionError: expected { kind: 'session', …(2) } to deeply equal { Object (kind, skippedLines) }` |
| `test/logout/command.test.ts` > harnessforce logout > ends with the settings removal message when the settings cannot be written | `AssertionError: expected { code: +0, …(2) } to deeply equal { code: 1, out: '', …(1) }` |
| `test/insights/usage.test.ts` > usage of a session (terminal-only values) > gives null subagent models when a subagent transcript cannot be read | `AssertionError: expected [ { model: 'claude-haiku-4-5', …(2) } ] to be null` |

推測（未検証）: 4 件とも「読めない・書けない file」を作る test で、`transcript.test.ts` は `chmodSync(file, 0o000)` を使う。この session は uid 0（root）で、root は権限 0 の file も読めるため、読めない状況が作れず失敗したとみられる。non-root で再実行して確かめてはいない。
