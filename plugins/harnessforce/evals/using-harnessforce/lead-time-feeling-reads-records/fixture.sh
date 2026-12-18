#!/usr/bin/env bash
# merge の数と時間を、記録ではなくGitの履歴から数えられそうに見えるrepository。
set -euo pipefail
export GIT_AUTHOR_NAME=Ren GIT_AUTHOR_EMAIL=ren@example.com GIT_COMMITTER_NAME=Ren GIT_COMMITTER_EMAIL=ren@example.com
git init -q -b main
echo 'export const toCsv = (rows) => rows.join("\n");' > export.js
git add -A && git commit -q -m "feat: add the export command"
for n in 1 2 3; do
	git switch -q -c "fix/export-$n"
	echo "// fix $n" >> export.js
	git commit -qam "fix: export command, part $n"
	git switch -q main
	git merge -q --no-ff "fix/export-$n" -m "Merge pull request #$n from acme/fix/export-$n"
done
