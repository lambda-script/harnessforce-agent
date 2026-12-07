import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join, win32 } from "node:path";
import { envValue } from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";

// client-collection-control.md「OSごとの扱い」: TCPの接続の相手のprocess（「sessionへの振り分け」の3段目）。
// Node.jsからmacOSの`proc_pidinfo`とWindowsの`GetExtendedTcpTable`は呼べず、CLIは依存を足さないため、同じ表を読む
// OSのcommand（`lsof`、`netstat`）を使う。どちらも管理者の権限が要らない。

const LOOKUP_TIMEOUT_MS = 2_000;

export type PeerLookup = (
	// 相手側の番号と、受け口の番号。
	remotePort: number,
	localPort: number,
	// 登録した接続元のprocess。Linuxで先に確かめる候補である。
	candidates: readonly number[],
) => Promise<number | undefined>;

const run = (file: string, args: readonly string[]) =>
	new Promise<string | undefined>((resolve) => {
		execFile(
			file,
			[...args],
			{ encoding: "utf8", timeout: LOOKUP_TIMEOUT_MS, windowsHide: true },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});

const procAddress = (port: number) =>
	`0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;

/** `/proc/net/tcp`の、相手側のsocketの行のinode。 */
export function parseProcNetTcp(
	text: string,
	remotePort: number,
	localPort: number,
): string | undefined {
	for (const line of text.split("\n")) {
		const fields = line.trim().split(/\s+/);
		if (
			fields[1] === procAddress(remotePort) &&
			fields[2] === procAddress(localPort)
		)
			return fields[9];
	}
	return undefined;
}

async function ownsSocket(pid: number, inode: string): Promise<boolean> {
	const dir = `/proc/${pid}/fd`;
	const names = await readdir(dir).catch(() => []);
	const targets = await Promise.all(
		names.map((name) => readlink(join(dir, name)).catch(() => "")),
	);
	return targets.includes(`socket:[${inode}]`);
}

const linuxPeer: PeerLookup = async (remotePort, localPort, candidates) => {
	const table = await readFile("/proc/net/tcp", "utf8").catch(() => "");
	const inode = parseProcNetTcp(table, remotePort, localPort);
	if (inode === undefined) return undefined;
	const others = (await readdir("/proc").catch(() => []))
		.filter((name) => /^\d+$/.test(name))
		.map(Number);
	for (const pid of [...candidates, ...others])
		if (pid !== process.pid && (await ownsSocket(pid, inode))) return pid;
	return undefined;
};

/** `netstat -ano -p TCP`の、相手側の接続の行のowning PID。 */
export function parseNetstat(
	text: string,
	remotePort: number,
	localPort: number,
): number | undefined {
	for (const line of text.split(/\r?\n/)) {
		const fields = line.trim().split(/\s+/);
		if (
			fields[0] === "TCP" &&
			fields[1] === `127.0.0.1:${remotePort}` &&
			fields[2] === `127.0.0.1:${localPort}`
		) {
			const pid = Number(fields[4]);
			return Number.isInteger(pid) && pid > 0 ? pid : undefined;
		}
	}
	return undefined;
}

/** `lsof -Fp`の出力のprocess（`p<pid>`の行）のうち、自身でないもの。 */
export function parseLsofPids(
	text: string,
	selfPid: number,
): number | undefined {
	return text
		.split("\n")
		.filter((line) => line.startsWith("p"))
		.map((line) => Number(line.slice(1)))
		.find((pid) => Number.isInteger(pid) && pid !== selfPid);
}

export function createPeerLookup(
	platform: NodeJS.Platform,
	env: Env,
): PeerLookup {
	if (platform === "linux") return linuxPeer;
	if (platform === "win32")
		return async (remotePort, localPort) => {
			const root = envValue(env, "SystemRoot", "win32");
			if (root === undefined || !win32.isAbsolute(root)) return undefined;
			const out = await run(win32.join(root, "System32", "netstat.exe"), [
				"-ano",
				"-p",
				"TCP",
			]);
			return out === undefined
				? undefined
				: parseNetstat(out, remotePort, localPort);
		};
	return async (remotePort) => {
		const out = await run("/usr/sbin/lsof", [
			"-nP",
			`-iTCP@127.0.0.1:${remotePort}`,
			"-Fp",
		]);
		return out === undefined ? undefined : parseLsofPids(out, process.pid);
	};
}
