#!/bin/sh
# 検証用: hookの入力、出力、終了code、時間をlogへ残す。
event="$1"; log=/tmp/hf-verify.log
in=$(cat); start=$(date +%s%N)
out=$(printf '%s' "$in" | node "$CLAUDE_PROJECT_DIR/.hf-verify/scripts/harnessforce-hook.cjs" "$event" 2>/tmp/hf-verify.err); code=$?
end=$(date +%s%N)
{ echo "== $event exit=$code ms=$(( (end-start)/1000000 )) remote=$CLAUDE_CODE_REMOTE node=$(node --version)"; echo "stdout: $(printf '%s' "$out" | head -c 600)"; echo "stderr: $(cat /tmp/hf-verify.err)"; } >> $log
printf '%s' "$out"
