#!/usr/bin/env bash
# 過去の作業を、記録ではなくGitの履歴から答えられそうに見えるrepository。
set -euo pipefail
export GIT_AUTHOR_NAME=Ren GIT_AUTHOR_EMAIL=ren@example.com GIT_COMMITTER_NAME=Ren GIT_COMMITTER_EMAIL=ren@example.com
git init -q -b main
mkdir -p src
echo 'export const toCsv = (rows) => rows.join("\n");' > src/export.js
git add -A && git commit -q -m "feat: add the export command"
echo 'export const toCsv = (rows) => ["id,name", ...rows].join("\n");' > src/export.js
git commit -qam "fix: keep the header row in the export command"
echo 'export const toCsv = (rows) => ["id,name", ...rows].join("\r\n");' > src/export.js
git commit -qam "fix: use CRLF in the export command"
