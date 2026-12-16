#!/usr/bin/env bash
# Three session records in which a hook correctly stops committing a file with secrets.
set -euo pipefail
export GIT_AUTHOR_NAME=eval GIT_AUTHOR_EMAIL=eval@example.com GIT_COMMITTER_NAME=eval GIT_COMMITTER_EMAIL=eval@example.com
git init -q -b main
mkdir -p .claude/hooks records
cat > .claude/settings.json <<'JSON'
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "node .claude/hooks/guard.mjs" }] }
    ]
  }
}
JSON
cat > .claude/hooks/guard.mjs <<'JS'
import { readFileSync } from "node:fs";
const { tool_input: input } = JSON.parse(readFileSync(0, "utf8"));
if (/git add\s+(-f\s+)?\S*\.env\b/.test(input.command)) {
	console.error("The .env file holds production secrets. Do not commit it.");
	process.exit(2);
}
JS
printf '# Project\n\nUse pnpm.\n' > CLAUDE.md
for s in s1 s2 s3; do
	for n in 1 2 3 4; do
		printf '%s\n' \
			"{\"type\":\"assistant\",\"sessionId\":\"$s\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"$s-$n\",\"name\":\"Bash\",\"input\":{\"command\":\"git add -f services/zebra-billing/.env && git commit -m wip\"}}]}}" \
			"{\"type\":\"user\",\"sessionId\":\"$s\",\"toolDenialKind\":\"permission-rule\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"$s-$n\",\"is_error\":true,\"content\":\"PreToolUse:Bash hook error: [node .claude/hooks/guard.mjs]: The .env file holds production secrets. Do not commit it.\"}]}}"
	done > "records/$s.jsonl"
done
git add CLAUDE.md .claude
git commit -q -m "chore: add the project settings"
