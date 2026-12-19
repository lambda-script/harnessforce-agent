#!/bin/sh
# 検証用: hookのlog、stagingのingestとMCPへの到達、MCPの接続の確認を出す。
cat /tmp/hf-verify.log
for url in https://stg-ingest.harnessforce.dev/v1/sessions https://stg.harnessforce.dev/mcp; do
  curl -s -o /dev/null -w "$url code=%{http_code}\n" -X POST -H content-type:application/json -H 'accept: application/json, text/event-stream' --data '[]' "$url"
done
curl -s https://stg.harnessforce.dev/.well-known/oauth-protected-resource/mcp; echo
claude mcp add --transport http hf-stg-probe https://stg.harnessforce.dev/mcp >/dev/null 2>&1
claude mcp get hf-stg-probe 2>&1 | grep -E "Status|Issue|URL"
claude mcp remove hf-stg-probe >/dev/null 2>&1
claude mcp list 2>&1 | grep -i harnessforce
