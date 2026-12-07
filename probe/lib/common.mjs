import { execFile, spawn } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
} from "node:fs";
import https from "node:https";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

// 試作の転送口、helper、hook、loginが共有する部分。

export const TOKEN_HEADER = "x-harnessforce-forward-token";
export const PROCESS_HEADER = "x-harnessforce-agent-process";
export const FORWARD_SCRIPT = fileURLToPath(
	new URL("../forward.mjs", import.meta.url),
);
export const IS_WINDOWS = process.platform === "win32";

export const paths = (stateDir) => ({
	stateDir,
	config: join(stateDir, "probe.json"),
	caCert: join(stateDir, "ca.pem"),
	caKey: join(stateDir, "ca-key.pem"),
	cert: join(stateDir, "server.pem"),
	key: join(stateDir, "server-key.pem"),
	token: join(stateDir, "token"),
	lock: join(stateDir, "forward.lock"),
	log: join(stateDir, "forward.log"),
	pid: join(stateDir, "forward.pid"),
	sessions: join(stateDir, "sessions"),
	received: join(stateDir, "received.jsonl"),
});

export const readConfig = (stateDir) =>
	JSON.parse(readFileSync(paths(stateDir).config, "utf8"));

export function log(stateDir, who, message) {
	appendFileSync(
		paths(stateDir).log,
		`${new Date().toISOString()} ${who}[${process.pid}] ${message}\n`,
	);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const exec = (file, args, timeout = 5_000) =>
	new Promise((resolve) => {
		execFile(
			file,
			args,
			{ encoding: "utf8", timeout, windowsHide: true },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});

const powershell = () =>
	join(
		process.env.SystemRoot ?? "C:\\Windows",
		"System32",
		"WindowsPowerShell",
		"v1.0",
		"powershell.exe",
	);

// { parentPid, name, startedAt, commandLine }。読めなければundefined。
export async function processInfo(pid) {
	if (process.platform === "linux") {
		try {
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			const close = stat.lastIndexOf(")");
			const fields = stat
				.slice(close + 1)
				.trim()
				.split(/\s+/);
			return {
				parentPid: Number(fields[1]),
				name: stat.slice(stat.indexOf("(") + 1, close),
				startedAt: fields[19],
				commandLine: readFileSync(`/proc/${pid}/cmdline`, "utf8")
					.split("\0")
					.join(" "),
			};
		} catch {
			return undefined;
		}
	}
	if (IS_WINDOWS) {
		const out = await exec(powershell(), [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.ParentProcessId)|$($p.CreationDate.Ticks)|$($p.Name)|$($p.CommandLine)" }`,
		]);
		const [parentPid, startedAt, name, ...commandLine] = (out ?? "")
			.trim()
			.split("|");
		if (!parentPid || !startedAt || !name) return undefined;
		return {
			parentPid: Number(parentPid),
			name,
			startedAt,
			commandLine: commandLine.join("|"),
		};
	}
	const [out, args] = await Promise.all([
		exec("/bin/ps", ["-o", "ppid=,lstart=,comm=", "-p", String(pid)]),
		exec("/bin/ps", ["-o", "args=", "-p", String(pid)]),
	]);
	const match = /^\s*(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+?)\s*$/.exec(
		out ?? "",
	);
	if (!match) return undefined;
	return {
		parentPid: Number(match[1]),
		name: basename(match[3]).replace(/^-/, ""),
		startedAt: match[2].replace(/\s+/g, " "),
		commandLine: (args ?? "").trim(),
	};
}

const WRAPPERS = new Set([
	"sh",
	"bash",
	"dash",
	"zsh",
	"env",
	"cmd.exe",
	"powershell.exe",
	"pwsh.exe",
	"pwsh",
	"conhost.exe",
]);

// 親から辿り、shellでない最初の祖先（agentのprocess）。辿った名前の列も返す（結果の記録のため）。
export async function findAgentProcess() {
	let pid = process.ppid;
	const chain = [];
	for (let depth = 0; depth < 8; depth += 1) {
		if (!Number.isInteger(pid) || pid <= 1) break;
		const info = await processInfo(pid);
		if (!info) break;
		chain.push(`${info.name}(${pid})`);
		if (!WRAPPERS.has(info.name.toLowerCase()))
			return {
				pid,
				startedAt: info.startedAt,
				name: info.name,
				commandLine: info.commandLine,
				chain,
			};
		pid = info.parentPid;
	}
	return { chain };
}

export async function isAlive(pid, startedAt) {
	const info = await processInfo(pid);
	return info !== undefined && info.startedAt === startedAt;
}

// 127.0.0.1のTCPの接続の相手のprocess。remotePortは相手側の番号、serverPortは受け口の番号。
export async function peerPid(remotePort, serverPort, candidates = []) {
	if (process.platform === "linux") {
		const hex = (port) =>
			`0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
		const row = readFileSync("/proc/net/tcp", "utf8")
			.split("\n")
			.map((line) => line.trim().split(/\s+/))
			.find((f) => f[1] === hex(remotePort) && f[2] === hex(serverPort));
		if (!row) return undefined;
		const target = `socket:[${row[9]}]`;
		const owns = (pid) => {
			try {
				return readdirSync(`/proc/${pid}/fd`).some((fd) => {
					try {
						return readlinkSync(`/proc/${pid}/fd/${fd}`) === target;
					} catch {
						return false;
					}
				});
			} catch {
				return false;
			}
		};
		const all = readdirSync("/proc")
			.filter((entry) => /^\d+$/.test(entry))
			.map(Number);
		return [...candidates, ...all].find(
			(pid) => pid !== process.pid && owns(pid),
		);
	}
	if (IS_WINDOWS) {
		const out = await exec(
			join(process.env.SystemRoot ?? "C:\\Windows", "System32", "netstat.exe"),
			["-ano", "-p", "TCP"],
		);
		for (const line of (out ?? "").split(/\r?\n/)) {
			const f = line.trim().split(/\s+/);
			if (
				f[0] === "TCP" &&
				f[1] === `127.0.0.1:${remotePort}` &&
				f[2] === `127.0.0.1:${serverPort}`
			)
				return Number(f[4]);
		}
		return undefined;
	}
	const out = await exec("/usr/sbin/lsof", [
		"-nP",
		`-iTCP@127.0.0.1:${remotePort}`,
		"-Fp",
	]);
	return (out ?? "")
		.split("\n")
		.filter((line) => line.startsWith("p"))
		.map((line) => Number(line.slice(1)))
		.find((pid) => pid !== process.pid);
}

// 転送口の健全性の確かめ。CAで検証したTLSで、tokenと接続元のprocessの組を付ける。
export function health(stateDir, agentProcess, timeoutMs = 1_000) {
	const p = paths(stateDir);
	const { port } = readConfig(stateDir);
	return new Promise((resolve) => {
		const request = https.get(
			{
				host: "127.0.0.1",
				port,
				path: "/harnessforce/health",
				ca: readFileSync(p.caCert),
				timeout: timeoutMs,
				agent: false,
				headers: {
					[TOKEN_HEADER]: readFileSync(p.token, "utf8").trim(),
					...(agentProcess?.pid
						? {
								[PROCESS_HEADER]: `${agentProcess.pid}:${agentProcess.startedAt}`,
							}
						: {}),
				},
			},
			(response) => {
				const chunks = [];
				response.on("data", (chunk) => chunks.push(chunk));
				response.on("end", () =>
					resolve({
						kind: response.statusCode === 200 ? "ok" : "refused",
						status: response.statusCode,
						body: Buffer.concat(chunks).toString("utf8"),
					}),
				);
			},
		);
		request.on("timeout", () => request.destroy(new Error("timeout")));
		request.on("error", (error) =>
			resolve({
				kind:
					error.code === "ECONNREFUSED" || error.message === "timeout"
						? "absent"
						: "untrusted",
				error: `${error.code ?? ""} ${error.message}`,
			}),
		);
	});
}

// `forward.lock`を排他で取る。取れたら放す関数、上限までに取れなければundefined。古いlock（10秒）は捨てる。
export async function acquireLock(stateDir, limitMs = 6_000) {
	const { lock } = paths(stateDir);
	const until = Date.now() + limitMs;
	for (;;) {
		try {
			closeSync(openSync(lock, "wx"));
			return () => rmSync(lock, { force: true });
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10_000)
					rmSync(lock, { force: true });
			} catch {}
			if (Date.now() > until) return undefined;
			await sleep(50);
		}
	}
}

// 転送口を、新しいsession（Unixは`setsid`）で、stdioをnull deviceにして起動し、終わりを待たない。
// Windowsでは、PowerShellから.NETの`Process.Start`（`UseShellExecute`）で起動し、PowerShellの終わりを待つ。
// Node.jsの`spawn`も`cmd.exe`の`start`も、継承できるhandleをすべて子へ渡すため、そうして起動した転送口は、
// Codexのstdoutとstderrのpipeを握り続け、Codexの出力を読む側が終わらなくなる（runnerで確かめた）。
// ShellExecuteで起動したprocessはhandleを受け継がない。窓は出さない（`WindowStyle`の`Hidden`）。
// PowerShellを待つのは、Node.jsがdetachedでない子を自身のjob objectへ入れ、自身の終了で殺すためである。
// detachedで起動したPowerShellは、consoleが無く、processを起動できなかった（同）。
export async function spawnForwarder(stateDir, launchedBy) {
	// `direct-spawn`のfileは、直接の起動で何が起きるかを比べるための試作の切り替え。
	if (IS_WINDOWS && !existsSync(join(stateDir, "direct-spawn"))) {
		const child = spawn(
			powershell(),
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"$i = New-Object System.Diagnostics.ProcessStartInfo; $i.FileName = $env:HF_FORWARD_NODE; $i.Arguments = $env:HF_FORWARD_ARGS; $i.UseShellExecute = $true; $i.WindowStyle = 'Hidden'; [System.Diagnostics.Process]::Start($i) | Out-Null",
			],
			{
				stdio: "ignore",
				windowsHide: true,
				env: {
					...process.env,
					HF_FORWARD_NODE: process.execPath,
					HF_FORWARD_ARGS: [FORWARD_SCRIPT, stateDir, launchedBy]
						.map((arg) => `"${arg}"`)
						.join(" "),
				},
			},
		);
		const code = await new Promise((resolve) => {
			child.on("exit", resolve);
			child.on("error", () => resolve(-1));
		});
		return `via powershell (exit ${code})`;
	}
	const child = spawn(
		process.execPath,
		[FORWARD_SCRIPT, stateDir, launchedBy],
		{ detached: true, stdio: "ignore", windowsHide: true },
	);
	child.unref();
	return child.pid;
}
