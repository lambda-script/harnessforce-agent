#!/bin/sh
# 手で確かめるためのCLIの起動。`real-device.ts`と同じく、保存先をfileに差し替えたCLIを、渡したhomeと最小の環境変数だけで動かす。
# 公開するCLIは`--version`でも起動の直後に固定の場所（~/.local/share/harnessforce）を書き換えうるため、利用者のhomeでは起動しない。
#
#   isolated-cli.sh <home> [harnessforceの引数...]
set -eu
[ $# -ge 1 ] || { echo "usage: $0 <home> [harnessforce arguments...]" >&2; exit 64; }
mkdir -p "$1"
home=$(cd "$1" && pwd -P)
shift
[ "$home" != "$(cd "$HOME" && pwd -P)" ] || { echo "refusing to run in your own home: $home" >&2; exit 64; }
cli=$(cd "$(dirname "$0")/../../.." && pwd -P)/egress-dist/bin.js
[ -f "$cli" ] || { echo "not built: $cli (see docs/runbooks/cli-verification.md)" >&2; exit 69; }

# version managerのshimは、HOMEを差し替えるとnodeを見つけられない。差し替える前に実体のpathを得る。
node=$(node -p process.execPath)
mkdir -p "$home/bin" "$home/tmp"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$node" "$cli" >"$home/bin/harnessforce"
# 利用者のブラウザを開かない。
for opener in xdg-open open; do
	printf '#!/bin/sh\nexit 1\n' >"$home/bin/$opener"
done
chmod +x "$home/bin/harnessforce" "$home/bin/xdg-open" "$home/bin/open"

exec env -i HOME="$home" PATH="$home/bin:$PATH" TMPDIR="$home/tmp" LANG=C.UTF-8 TERM="${TERM:-xterm-256color}" \
	HARNESSFORCE_EGRESS_KEYCHAIN="$home/keychain.json" "$node" "$cli" "$@"
