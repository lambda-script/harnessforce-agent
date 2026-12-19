#!/bin/sh
# SessionStartのhookを手で動かし、利用者に示す1行（systemMessage）と時間を出す。
start=$(date +%s%N)
printf '{"session_id":"manual-1","cwd":"%s","source":"startup"}' "$PWD" \
  | node .hf-verify/scripts/harnessforce-hook.cjs session-start 2>/tmp/hf-show.err \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const o=JSON.parse(d);console.log("context:",o.hookSpecificOutput.additionalContext.split("\n")[0]);console.log("systemMessage:",o.systemMessage)})'
echo "exit=$? ms=$(( ($(date +%s%N)-start)/1000000 ))"
grep -v UNDICI /tmp/hf-show.err | grep -v trace-warnings
