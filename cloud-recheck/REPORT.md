# cloud 環境の再実測（harnessforce-agent）

実測日: 2026-12-20。cloud session、root、repository の code は変えていない。

## 結論

- `pnpm lint` `pnpm typecheck` `pnpm test` が `Exec format error (os error 8)` で落ちる原因は、pnpm 12.30.1 が `packageManager` の版を `~/.local/share/pnpm/.tools/pnpm/12.30.1/` に入れるとき、lifecycle script（`install.js`）が走らず、bin が shebang の無い shell の placeholder のまま残ることである。turbo は task ごとにこの path を shell を介さず直接 exec するので、ENOEXEC になる。
- `git-repository.test.ts` の 1 件は、環境変数 `GIT_CONFIG_COUNT=3` が持つ `url.https://github.com/.insteadOf git@github.com:` が `git remote get-url` に効くために落ちる。turbo 経由では環境変数が落ちるため通り、vitest を直接呼ぶと落ちる。
- 直すと、turbo 経由の test に cli の 4 件の失敗が残る。いずれも root は file の権限を無視するため落ちる test である。

## 1. 前提

| 項目 | 結果 |
| --- | --- |
| `wc -c /dev/null` | `0 /dev/null` |
| global の git config | user.name=Claude、signingkey は `/home/claude/.ssh/commit_signing_key.pub`、`gpg.format=ssh`、`gpg.ssh.program=/tmp/code-sign`、`commit.gpgsign=true` |
| system の git config | `filter.lfs.*` のみ。url の行は無い |
| `url.*` の出所 | file ではなく command line scope（`GIT_CONFIG_COUNT=3`、KEY_1 と KEY_2 が `url.https://github.com/.insteadOf`、値は `git@github.com:` と `ssh://git@github.com/`、KEY_0 は `credential.interactive=false`） |
| `grep -c 'lang>japanese' ~/.claude/CLAUDE.md`（setup 前） | 0 |
| `command -v lefthook shellcheck sqlite3`（setup 前） | 全て無し（終了 code 1）。setup script は環境に入っていない |

## 2. setup script の試走

`/root/cloud-setup.sh` を root で実行した。

- 終了 code 0、経過 18.5 秒（real）、stderr は空。
- この実行中に proxy が拒んだ host は無かった。後の確認 command の最中に `mise.jdx.dev:443` が 403 で 4 回拒まれた（`mise bin-paths` が引いた host。結果は offline の配置で出た）。
- 入った版: mise 2026.7.6、lefthook 2.1.15、shellcheck 0.12.0、actionlint 1.7.12、gitleaks 8.30.1、zizmor 1.33.1、lychee 0.24.2、sqlite3 3.45.1、node v22.24.0、pnpm 12.30.1。
- `MISE_OFFLINE=1 mise bin-paths lefthook@2 shellcheck@0.12 ruff@0.17 jq@1.8` は終了 code 0 で 4 path を返した（lefthook 2.1.15、shellcheck 0.12.0、ruff 0.17.7、jq 1.8.2）。
- `~/.claude/CLAUDE.md` の `lang>japanese` は 1 行に増えた。
- **`/root/.cache/ms-playwright` は作られなかった。** 環境変数 `PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers` が設定済みで、script の `npx playwright install` はそこへ向かう（`/opt/pw-browsers` に chromium-1217 と chromium-1243 が既にある）。script の「置き場は `/root/.cache/ms-playwright`」という前提は、この環境では成り立たない。script は stderr に何も出さなかった（`ls -d` の判定が偽で install が走り、成功した扱い）。lockfile の playwright の版（1.59.1）に合う chromium が `/opt/pw-browsers` にあるかは未確認。
- `/home/user/harnessforce` は無い。node の版は既定値 22.24.0、手順 5（検証の image の先取り）は走っていない。

## 3. 検査

### 3.1 `CI=1 pnpm install --frozen-lockfile`

終了 code 0、4.4 秒。lockfile は最新で解決は省略された。`Packages awaiting approval: tsdown skills` の表示が出る（`pnpm approve` の案内）。

### 3.2 turbo 経由の 3 command（修正前）

| command | 終了 code | 最初の error |
| --- | --- | --- |
| `pnpm lint` | 1 | `@harnessforce/semconv#lint: ERROR command finished with error: Exec format error (os error 8)` |
| `pnpm typecheck` | 1 | `//#typecheck:root: ERROR ... Exec format error (os error 8)` |
| `pnpm test` | 1 | `//#test:root: ERROR ... Exec format error (os error 8)` |

どれも 1 秒未満で落ちる。

### 3.3 切り分け

- `package.json`: `"packageManager": "pnpm@12.30.1"`。
- 実行される `pnpm` は `/opt/node22/bin/pnpm`（`/opt/node-tools/node_modules/.bin/pnpm` への symlink、`#!/usr/bin/env node` の script）。`pnpm --version` は 12.30.1。`turbo` は PATH に無く、`node_modules/.bin/turbo` は `#!/bin/bash` の shell script（4473 byte）で、実体は `node_modules/.pnpm/@turbo+linux-64@2.11.17/node_modules/@turbo/linux-64/bin/turbo`（`turbo-linux-*` という名前の directory は無い）。
- `strace -f -e trace=execve pnpm lint` で、turbo が起動しようとした program を特定した。

```
execve("/root/.local/share/pnpm/.tools/pnpm/12.30.1/bin/pnpm", ["...", "lint"], ...) = -1 ENOEXEC (Exec format error)
execve("/root/.local/share/pnpm/.tools/pnpm/12.30.1/bin/pnpm", ["...", "run", "lint:root"], ...) = -1 ENOEXEC (Exec format error)
```

- その program は `../node_modules/pnpm/pnpm` への symlink で、`file` の判定は ASCII text、先頭 4 byte は `od -c` で `#   p   n`（`# pn`）。中身は「pnpm's native binary replaces this file during installation (see ./install.js)... Shebang-less on purpose」で始まる placeholder である。
- 同じ directory に native binary がある: `node_modules/@pnpm/exe.linux-x64/pnpm`、先頭 4 byte は `177 E L F`。
- placeholder を置き換える `install.js` は、lifecycle script を止める install では走らない。`~/.local/share/pnpm/.tools` への導入では走っておらず、`pnpm-workspace.yaml` の `allowBuilds` や 12 の build の承認制が関わる見込みだが、どの設定が止めたかまでは未確認。
- shebang の無い file を `execve` すると ENOEXEC になる（shell は sh へ fallback するが、turbo は shell を介さない）。

### 3.4 直し方の裏取り（環境側の変更だけ。repository は不変）

1. placeholder の symlink 先へ native binary を copy して試した: `pnpm lint` 終了 code 0、`pnpm typecheck` 終了 code 0（3 秒）。
2. 元へ戻したあと、`cd ~/.local/share/pnpm/.tools/pnpm/12.30.1/node_modules/pnpm && node install.js` を実行した: 終了 code 0、`bin/pnpm` の先頭 4 byte が `177 E L F` になり、`pnpm lint` は終了 code 0。公式の手順で足りる。

### 3.5 直した後の `pnpm test`

終了 code 1、49 秒。root の 13 file、765 件、semconv の 329 件、agent-core の 416 件（1 skip）、test-support の 7 件は通る。cli だけが 4 件落ちる（2406 件通過、7 skip）。

| test | 期待と実際 |
| --- | --- |
| `test/import/sessions.test.ts` `counts unreadable files as skipped` | `skippedFiles` が 1 のはずが 0 |
| `test/import/transcript.test.ts` `reports a file it cannot open as unreadable` | 読めない file を読めた |
| `test/insights/usage.test.ts` `gives null subagent models when a subagent transcript cannot be read` | 同上 |
| `test/logout/command.test.ts` `ends with the settings removal message when the settings cannot be written` | 終了 code 1 のはずが 0 |

4 件とも、権限を落とした file を読めない前提の test で、uid 0 の root は権限を無視するため落ちる。非 root の user なら通るかは未確認。

### 3.6 `git-repository.test.ts` の 1 件

- `git config --show-origin --get-regexp '^url\.'` の出力は、`command line: url.https://github.com/.insteadof git@github.com:` と `command line: url.https://github.com/.insteadof ssh://git@github.com/` の 2 行。
- 落ちる 1 件は `writeGitRepository > writes a repository that the real git reads and checks without errors`。
  - 期待: `git@github.com:Acme/Web.git`
  - 実際: `https://github.com/Acme/Web.git`
- `git remote get-url` は `insteadOf` の書き換えを適用する。`GIT_CONFIG_COUNT=0` にすると `git@github.com:Acme/Web.git` を返す。
- `packages/test-support` で `pnpm exec vitest run test/git-repository.test.ts` を直接 2 回: 2 回とも 1 件失敗。
- turbo 経由の `pnpm test` では通る（2 tests passed）。turbo の strict な環境変数が `GIT_CONFIG_*` を task へ渡さないため。
- test 側は `GIT_CONFIG_*` を取り除いていない（`packages/test-support/src` に `GIT_CONFIG` の参照は無い）。

## 4. 原因と直し方の案（repository は変えていない）

1. **ENOEXEC（cloud の setup script で直す、推奨）。** setup script の末尾（pnpm を入れた後）で、`packageManager` の版を先に取り、placeholder を native binary に置き換える。例: `cd /home/user/<repository> && pnpm --version >/dev/null && node ~/.local/share/pnpm/.tools/pnpm/<版>/node_modules/pnpm/install.js`。版は `packageManager` から読む。代わりに、cloud の PATH にある pnpm（`/opt/node-tools` の版）を `packageManager` と同じ版に揃える方法もあるが、repository ごとに版が違うので script の側で毎回置き換える方が確実。置き換え後の確認に `pnpm lint` の終了 code 0 を使える。
2. **`git-repository.test.ts`（repository 側の案）。** test の `git` helper が `GIT_CONFIG_COUNT` `GIT_CONFIG_KEY_*` `GIT_CONFIG_VALUE_*` を子 process の環境から外すか、`GIT_CONFIG_COUNT=0` を渡す。cloud の proxy は clone の URL を書き換えるために、この環境変数を入れている。直す前に、この修正を repository で扱うかを決める必要がある。
3. **root で落ちる 4 件（repository 側の案）。** 権限による失敗を作る test を、`process.getuid?.() === 0` のときに skip する。または、権限に依らず読めない状況（directory を file の位置に置く、など）で作る。
4. **setup script の playwright（cloud の setup script 側）。** `PLAYWRIGHT_BROWSERS_PATH` が設定済みなら、置き場の判定と install 先をそれに合わせる。または `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright` を付けて install する。

## 5. 置いたもの

- `/root/cloud-setup.sh`（試走した script）。
- このコマンドの試験のために、`~/.local/share/pnpm/.tools/pnpm/12.30.1/node_modules/pnpm/install.js` を 1 回実行した（native binary への置き換えが済んだ状態で、以後の `pnpm` は通る）。
