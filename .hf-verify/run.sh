#!/bin/sh
# 検証用: 配布のbuild（distribution/harnessforce、productionが既定）のhookを動かし、入出力、終了code、時間をlogへ残す。
event="$1"; log=/tmp/hf-verify.log
in=$(cat); start=$(date +%s%N)
out=$(printf '%s' "$in" | node "$CLAUDE_PROJECT_DIR/distribution/harnessforce/scripts/harnessforce-hook.cjs" "$event" 2>/tmp/hf-verify.err); code=$?
end=$(date +%s%N)
{ echo "== $event exit=$code ms=$(( (end-start)/1000000 )) remote=$CLAUDE_CODE_REMOTE url=$HARNESSFORCE_URL node=$(node --version)"; echo "stdout: $(printf '%s' "$out" | head -c 300)"; echo "systemMessage: $(printf '%s' "$out" | grep -o '"systemMessage":"[^"]*"')"; echo "stderr: $(grep -v -e UNDICI -e trace-warnings /tmp/hf-verify.err)"; } >> $log
printf '%s' "$out"
