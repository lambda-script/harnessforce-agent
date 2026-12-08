import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, win32 } from "node:path";
import { envValue } from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";

// client-collection-control.md「Claude Code」: `harnessforce otel-headers`の判定を再利用する単位。helperの祖先のうち
// agentのprocessの識別子と開始の時刻の組で、helperがshellを介して起動されても同じ組になる。

export type AgentProcess = { pid: number; startedAt: string };
type ProcessInfo = {
	parentPid: number;
	name: string;
	startedAt: string;
	// 起動の引数の全体。読めなければ空。
	commandLine: string;
};
export type ReadProcess = (pid: number) => Promise<ProcessInfo | undefined>;

// agentがhelperを起動するときに間へ入るprocess。shellと、npmのshimが使うlauncherである。
const WRAPPERS = new Set([
	"sh",
	"bash",
	"dash",
	"zsh",
	"fish",
	"ksh",
	"ash",
	"busybox",
	"env",
	"cmd.exe",
	"powershell.exe",
	"pwsh.exe",
	"pwsh",
	"conhost.exe",
]);
// 祖先を辿る上限。壊れた親子関係で終わらなくなることを防ぐ。
const MAX_DEPTH = 8;

/**
 * 自身の親から辿り、shellでも自身の起動し直しでもない最初の祖先をagentのprocessとする。辿れない、またはinit（pid 1）まで
 * 着いた場合はundefinedで、呼び出し側は判定を再利用しない。
 * selfScriptは実行中の`harnessforce`のscriptのpath。実行時の変数を除いて起動し直した場合、親は同じscriptを実行する
 * `harnessforce`であり、agentではない。環境変数で親を受け渡さないのは、repositoryのsettingsが書ける値で、
 * 別のprocessの記録を読ませないためである。
 */
export async function findAgentProcess(
	parentPid: number,
	read: ReadProcess,
	selfScript: string,
): Promise<AgentProcess | undefined> {
	let pid = parentPid;
	for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
		if (!Number.isInteger(pid) || pid <= 1) return undefined;
		const info = await read(pid).catch(() => undefined);
		if (!info) return undefined;
		const isRelaunch =
			selfScript !== "" && info.commandLine.includes(selfScript);
		if (!WRAPPERS.has(info.name.toLowerCase()) && !isRelaunch)
			return { pid, startedAt: info.startedAt };
		pid = info.parentPid;
	}
	return undefined;
}

// `/proc/<pid>/stat`: 2つ目の欄（comm）は括弧で囲まれ、空白と括弧を含みうるため、最後の`)`で分ける。
// 残りの欄は3つ目（state）から始まり、ppidは4つ目、starttimeは22個目である（proc(5)）。
export function parseProcStat(
	stat: string,
	commandLine: string,
): ProcessInfo | undefined {
	const open = stat.indexOf("(");
	const close = stat.lastIndexOf(")");
	if (open < 0 || close < open) return undefined;
	const fields = stat
		.slice(close + 1)
		.trim()
		.split(/\s+/);
	const parentPid = Number(fields[1]);
	const startedAt = fields[19];
	if (!Number.isInteger(parentPid) || !startedAt || !/^\d+$/.test(startedAt))
		return undefined;
	return {
		parentPid,
		name: stat.slice(open + 1, close),
		startedAt,
		commandLine,
	};
}

const PS_TIMEOUT_MS = 1_000;

const exec = (
	file: string,
	args: readonly string[],
): Promise<string | undefined> =>
	new Promise((resolve) => {
		execFile(
			file,
			args,
			{ encoding: "utf8", timeout: PS_TIMEOUT_MS, windowsHide: true },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});

// `ps -o ppid=,lstart=,comm=`の1行。lstartは5語（"Mon Dec  7 10:00:00 2026"）で、commは残りの全部。
export function parsePsLine(
	line: string,
	commandLine: string,
): ProcessInfo | undefined {
	const match = /^\s*(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+?)\s*$/.exec(
		line,
	);
	if (!match) return undefined;
	const [, parentPid, startedAt, command] = match;
	return {
		parentPid: Number(parentPid),
		name: basename(command as string).replace(/^-/, ""),
		startedAt: (startedAt as string).replace(/\s+/g, " "),
		commandLine,
	};
}

// PowerShellの1行（`<ppid>|<開始の時刻のticks>|<名前>|<起動の引数>`）。起動の引数は`|`を含みうる。
export function parseWindowsLine(line: string): ProcessInfo | undefined {
	const [parentPid, startedAt, name, ...commandLine] = line.trim().split("|");
	if (!parentPid || !startedAt || !name || !/^\d+$/.test(parentPid))
		return undefined;
	return {
		parentPid: Number(parentPid),
		name,
		startedAt,
		commandLine: commandLine.join("|"),
	};
}

// PowerShellは名前で探させず、Windowsのdirectoryの下の絶対pathで起動する（correlation.md「commandの解決」）。
// `SystemRoot`が絶対pathでなければ起動せず、呼び出し側は判定を再利用しない。
export function powershellPath(env: Env): string | undefined {
	const systemRoot = envValue(env, "SystemRoot", "win32");
	return systemRoot !== undefined && win32.isAbsolute(systemRoot)
		? win32.join(
				systemRoot,
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			)
		: undefined;
}

export function createProcessReader(
	platform: NodeJS.Platform,
	env: Env,
): ReadProcess {
	if (platform === "linux")
		return async (pid) => {
			const [stat, commandLine] = await Promise.all([
				readFile(`/proc/${pid}/stat`, "utf8"),
				readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""),
			]);
			return parseProcStat(stat, commandLine.split("\0").join(" "));
		};
	if (platform === "win32")
		return async (pid) => {
			const powershell = powershellPath(env);
			if (powershell === undefined) return undefined;
			const out = await exec(powershell, [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.ParentProcessId)|$($p.CreationDate.Ticks)|$($p.Name)|$($p.CommandLine)" }`,
			]);
			return out === undefined ? undefined : parseWindowsLine(out);
		};
	return async (pid) => {
		const ps = (format: string) =>
			exec("/bin/ps", ["-o", format, "-p", String(pid)]);
		const [out, commandLine] = await Promise.all([
			ps("ppid=,lstart=,comm="),
			ps("args="),
		]);
		return out === undefined
			? undefined
			: parsePsLine(out, commandLine?.trim() ?? "");
	};
}
