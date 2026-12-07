import { open, rm, stat } from "node:fs/promises";
import { forwardPaths } from "./store.js";

// client-collection-control.md「転送口の起動」の3: 同時に呼ばれたhelper（Windowsではhookとlogin）が、起動を重ねないためのlock。

const POLL_MS = 50;
// lockを持ったprocessが殺された場合に残るfileを、この時間で捨てる。持つ側の処理は起動と最大5秒の待ちである。
const STALE_AFTER_MS = 10_000;

/** `forward.lock`を排他で取る。取れたら放す関数、上限までに取れなければundefined。 */
export async function acquireForwardLock(
	homeDir: string,
	limitMs: number,
	sleep: (ms: number) => Promise<unknown>,
): Promise<(() => Promise<void>) | undefined> {
	const { lock } = forwardPaths(homeDir);
	const until = Date.now() + limitMs;
	for (;;) {
		try {
			await (await open(lock, "wx", 0o600)).close();
			return () => rm(lock, { force: true });
		} catch {
			const info = await stat(lock).catch(() => undefined);
			if (info && Date.now() - info.mtimeMs > STALE_AFTER_MS)
				await rm(lock, { force: true });
			if (Date.now() >= until) return undefined;
			await sleep(POLL_MS);
		}
	}
}
