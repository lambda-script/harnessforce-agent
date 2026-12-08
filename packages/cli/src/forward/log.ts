import { appendFile, rename, stat } from "node:fs/promises";
import { forwardPaths } from "./store.js";

// client-collection-control.md「失敗の扱い」: helper、hook、login、転送口が理由を書くlog。recordの中身とtokenは書かない。

const MAX_LOG_BYTES = 1024 * 1024;

export type ForwardLogWriter =
	| "forward"
	| "helper"
	| "login"
	| `hook ${string}`;

/** 1行を足す。1 MiBを超えていたら、1世代だけ残して切り替える。書けなくても呼び出し側を止めない。 */
export async function appendForwardLog(
	homeDir: string,
	writer: ForwardLogWriter,
	message: string,
	now: Date,
): Promise<void> {
	const { log } = forwardPaths(homeDir);
	try {
		const info = await stat(log).catch(() => undefined);
		if (info && info.size > MAX_LOG_BYTES) await rename(log, `${log}.1`);
		await appendFile(
			log,
			`${now.toISOString()} ${writer}[${process.pid}] ${message}\n`,
			{ mode: 0o600 },
		);
	} catch {
		// logが書けないことは、送信の判断を変えない。
	}
}
