import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cloudDir, hasMarker } from "./marker.js";

/**
 * cli-collection.md「Codexのcloud」: 常駐の送信の間隔。VMが消える前の最後の送信が届かなくても、失う値を最後の1間隔に限る。
 */
const WATCH_INTERVAL_MS = 30_000;

export const watchPidPath = (homeDir: string) =>
	join(cloudDir(homeDir), "watch.pid");

export type WatchDeps = {
	homeDir: string;
	pid: number;
	// pidのprocessが動いているか。
	isAlive: (pid: number) => boolean;
	sleep: (ms: number) => Promise<void>;
	collect: () => Promise<unknown>;
};

const readPid = async (path: string) => {
	const text = await readFile(path, "utf8").catch(() => undefined);
	const pid = text === undefined ? Number.NaN : Number(text.trim());
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

// cli-collection.md「重複の規則」: 常駐はVMごとに1つとする。既に動いていれば起動しない。
async function acquire(deps: WatchDeps): Promise<boolean> {
	const path = watchPidPath(deps.homeDir);
	await mkdir(cloudDir(deps.homeDir), { recursive: true, mode: 0o700 });
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			await writeFile(path, `${deps.pid}\n`, { flag: "wx", mode: 0o600 });
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
		}
		const owner = await readPid(path);
		if (owner !== undefined && owner !== deps.pid && deps.isAlive(owner))
			return false;
		await unlink(path).catch(() => undefined);
	}
	return false;
}

/**
 * `harnessforce collect --watch`: cloudの動作の印がある間、一定の間隔で累積の値を送る。印が消えたら終わる。どの失敗でも
 * 次の間隔で送り直す。
 */
export async function watch(deps: WatchDeps): Promise<number> {
	if (!hasMarker(deps.homeDir)) return 0;
	if (!(await acquire(deps))) return 0;
	const path = watchPidPath(deps.homeDir);
	try {
		while (hasMarker(deps.homeDir)) {
			await deps.collect().catch(() => undefined);
			await deps.sleep(WATCH_INTERVAL_MS);
		}
	} finally {
		if ((await readPid(path)) === deps.pid)
			await unlink(path).catch(() => undefined);
	}
	return 0;
}
