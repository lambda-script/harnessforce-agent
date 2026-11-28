import { execFile } from "node:child_process";
import { readFixedEntry } from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import {
	commandLineFor,
	findCommand,
	type LookupFileSystem,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";

// `harnessforce otel-headers`でkeychainの利用者用IngestKeyを読んだ結果（correlation.md「実行環境」）。
// missingはhookがCLIを見つけられない場合（PATHにも、CLIの固定の場所にも無い）。absent、withheld、unreadableは`harnessforce otel-headers`の
// 終了コード3、4、それ以外の失敗で、hookが表示する文言を分ける（correlation.md「送信の健全性」）。
// cliUnsupportedは終了コード5で、CLIの版が対応外のためkeyを出さなかった場合（client-updates.md「送信の停止」）。
export type UserKeyRead =
	| { kind: "found"; key: string }
	| { kind: "missing" }
	| { kind: "absent" }
	| { kind: "withheld" }
	| { kind: "cliUnsupported" }
	| { kind: "unreadable" };

// 終了コード0で上限時間内に終わったときだけokとする。exitCodeは上限時間内に0以外で終わったときの終了コード。
export type ExecHf = (
	file: string,
	args: readonly string[],
	options: { timeoutMs: number; windowsVerbatimArguments: boolean; env: Env },
) => Promise<{ ok: boolean; stdout: string; exitCode?: number }>;

// 送信の上限時間（2秒）とは別に数える起動の上限時間。
const HF_TIMEOUT_MS = 1000;
const HF_OUTPUT_LIMIT_BYTES = 64 * 1024;
const BEARER = /^Bearer (\S+)$/;
const FAILURES: Record<number, UserKeyRead> = {
	3: { kind: "absent" },
	4: { kind: "withheld" },
	5: { kind: "cliUnsupported" },
};

function parseKey(stdout: string): string | undefined {
	try {
		const value: unknown = JSON.parse(stdout);
		if (!isObject(value)) return undefined;
		const authorization = value.Authorization;
		return typeof authorization === "string"
			? BEARER.exec(authorization)?.[1]
			: undefined;
	} catch {
		return undefined;
	}
}

type ReaderOptions = {
	platform: NodeJS.Platform;
	env: Env;
	exec: ExecHf;
	// hookのprocessの現在のdirectory。入力のcwdと並べて除外の基点にする（correlation.md「commandの解決」）。
	processCwd: string;
	// CLIの固定の場所を求めるhome directoryと、そのCLIを起動するhook自身のNode.js（correlation.md「実行環境」）。
	homeDir: string;
	execPath: string;
	fs?: LookupFileSystem;
};

type ExecResult = Awaited<ReturnType<ExecHf>>;

// correlation.md「実行環境」の見つけ方と子プロセスの環境で`harnessforce <args>`を起動する。起動しなければundefined。
function createHfRunner({
	platform,
	env,
	exec,
	processCwd,
	fs,
	homeDir,
	execPath,
}: ReaderOptions): (
	cwd: string,
	args: readonly string[],
) => Promise<ExecResult | undefined> {
	// PATHに無ければ、CLIの固定の場所のCLIをhook自身のNode.jsで起動する。PATHの`node`に依らない。
	const fixedCommandLine = async (args: readonly string[]) => {
		const entry = await readFixedEntry({ platform, env, homeDir });
		return entry === undefined
			? undefined
			: { file: execPath, args: [entry, ...args], verbatim: false };
	};
	return async (cwd, args) => {
		const context = {
			platform,
			env,
			bases: [processCwd, cwd],
			...(fs ? { fs } : {}),
		};
		const file = await findCommand("harnessforce", context);
		// 起動できない`.cmd`（pathが%や!を含む、nodeやcmd.exeが無い）は、harnessforceがPATHに無い場合と同じに扱う。
		const fromPath =
			file === undefined
				? undefined
				: await commandLineFor(file, args, context, { quoteArgs: false });
		const command = fromPath ?? (await fixedCommandLine(args));
		if (!command) return undefined;
		// hookの上限時間を、kernelのkeyringからSecret Serviceへ移す処理で使わせない（correlation.md「CLI」）。
		return exec(command.file, command.args, {
			timeoutMs: HF_TIMEOUT_MS,
			windowsVerbatimArguments: command.verbatim,
			env: { ...env, HARNESSFORCE_NO_MIGRATE: "1" },
		});
	};
}

export function createUserKeyReader(
	options: ReaderOptions,
): (cwd: string) => Promise<UserKeyRead> {
	const run = createHfRunner(options);
	return async (cwd) => {
		const result = await run(cwd, ["otel-headers"]);
		if (!result) return { kind: "missing" };
		const key = result.ok ? parseKey(result.stdout) : undefined;
		if (key) return { kind: "found", key };
		return (
			(result.exitCode !== undefined && FAILURES[result.exitCode]) || {
				kind: "unreadable",
			}
		);
	};
}

// client-updates.md「pluginが必要とするCLIの版」: `harnessforce --version`の出力。上限時間内に0で終わったときだけ返す。
export function createCliVersionReader(
	options: ReaderOptions,
): (cwd: string) => Promise<string | undefined> {
	const run = createHfRunner(options);
	return async (cwd) => {
		const result = await run(cwd, ["--version"]);
		return result?.ok ? result.stdout : undefined;
	};
}

export const execHf: ExecHf = (file, args, options) =>
	new Promise((resolve) => {
		execFile(
			file,
			args,
			{
				encoding: "utf8",
				env: options.env,
				timeout: options.timeoutMs,
				killSignal: "SIGKILL",
				maxBuffer: HF_OUTPUT_LIMIT_BYTES,
				windowsHide: true,
				windowsVerbatimArguments: options.windowsVerbatimArguments,
			},
			(error, stdout) =>
				resolve({
					ok: !error,
					stdout,
					// 上限時間で止めたprocessの終了コードは使わない。
					...(error && !error.killed && typeof error.code === "number"
						? { exitCode: error.code }
						: {}),
				}),
		);
	});
