import { execFile, spawn } from "node:child_process";
import { readFixedEntry } from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import {
	commandLineFor,
	findCommand,
	type LookupFileSystem,
	nodeScriptFor,
} from "@harnessforce/agent-core/process/lookup";
import {
	type SessionContextLevel,
	sessionContextLevelOf,
} from "@harnessforce/agent-core/session-context";
import type { Env } from "@harnessforce/agent-core/types";
import type { SendConfiguration } from "@harnessforce/semconv";
import type { NamedAgent } from "./input.js";

// `harnessforce allow`で、送ってよいかの判定と、判定で決めたWorkspaceの利用者用IngestKeyを読んだ結果
// （client-collection-control.md「hookの送信」、correlation.md「実行環境」）。
// missingはhookがCLIを見つけられない場合（PATHにも、CLIの固定の場所にも無い）。absent、withheld、unreadableは終了コード3、4、
// それ以外の失敗で、hookが表示する文言を分ける（correlation.md「送信の健全性」）。
// cliUnsupportedは終了コード5で、CLIの版が対応外のためkeyを出さなかった場合（client-updates.md「送信の停止」）。
// notAllowedは終了コード6で、許可していないsession。設定の不備ではないため警告にしない。messageは送らない理由の1行。
// notLoggedInは、login済みのWorkspaceが無い端末。
// sessionの開始の判定でCLIが返す、注入するcontextの量と`minimal`の送信の状態の1行（client-collection-control.md「session contextの量」）。
// 欄を持たない版のCLIはundefinedで、hookは全文を注入する。
export type ContextChoice = { level: SessionContextLevel; statusLine?: string };

export type AllowRead =
	| {
			kind: "found";
			key: string;
			omitsConfigAndUsage: boolean;
			// 送ってよいrepository（正規化した名前）。
			repositories: string[];
			// sessionの開始の判定で、CLIが返す送信の構成（client-collection-control.md「metadataだけの構成」）。
			// 欄を持たない版のCLIと、形の合わない値はundefinedで、registrationに載せない。
			sendConfiguration?: SendConfiguration;
			// この仕様より前の端末へ1回だけ示す、選び直す手順の1行。
			notice?: string;
			context?: ContextChoice;
	  }
	| { kind: "notAllowed"; message?: string; context?: ContextChoice }
	| { kind: "notLoggedIn"; context?: ContextChoice }
	| { kind: "missing" }
	| { kind: "absent" }
	| { kind: "withheld" }
	| { kind: "cliUnsupported" }
	| { kind: "unreadable" };

// startsは、sessionの開始の判定（判定して記録する）。偽なら、開始時の記録だけを読む。
export type AllowRequest = {
	// 無ければ`claude_code`。Grok BuildのTerminal UIのsessionは`grok_build`を渡す。
	agent?: NamedAgent;
	cwd: string;
	sessionId: string;
	starts: boolean;
	// 作業位置のrepository。開始時に許可したsessionで、送ってよいものだけが返る。
	repositories?: readonly string[];
};

// ingestが利用者用のkeyを401で拒否したsession。CLIが、そのWorkspaceの許可の写しを消す。
export type UnauthorizedReport = {
	// 無ければ`claude_code`。Grok BuildのTerminal UIのsessionは`grok_build`を渡す。
	agent?: NamedAgent;
	cwd: string;
	sessionId: string;
};

// 終了コード0で上限時間内に終わったときだけokとする。exitCodeは上限時間内に0以外で終わったときの終了コード。
// timedOutは上限時間で止めたとき。
export type ExecHf = (
	file: string,
	args: readonly string[],
	options: { timeoutMs: number; windowsVerbatimArguments: boolean; env: Env },
) => Promise<{
	ok: boolean;
	stdout: string;
	exitCode?: number;
	timedOut?: boolean;
}>;

const EXIT_KEY_MISSING = 3;
const EXIT_NOT_ALLOWED = 6;

// 送信の上限時間（2秒）とは別に数える起動の上限時間。
const HF_TIMEOUT_MS = 1000;
// sessionの開始の判定の上限時間。CLIは、許可の写しを一度も持たない端末でだけ、最初の写しを最大5秒待つ
// （correlation.md「実行環境」）。SessionStartのhookの10秒から、送信の2秒を引いた内に収める。
const SESSION_START_TIMEOUT_MS = 7000;
const HF_OUTPUT_LIMIT_BYTES = 64 * 1024;
const BEARER = /^Bearer (\S+)$/;
// CLIが答えとして返す終了コード。これ以外で終わったPATHのharnessforceは、CLIでないものとして起動し直す。
const ANSWER_EXIT_CODES: readonly number[] = [3, 4, 5, EXIT_NOT_ALLOWED];
const FAILURES: Record<number, AllowRead> = {
	[EXIT_KEY_MISSING]: { kind: "absent" },
	4: { kind: "withheld" },
	5: { kind: "cliUnsupported" },
};

function parseOutput(stdout: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(stdout);
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

function withContext(output: Record<string, unknown> | undefined): {
	context?: ContextChoice;
} {
	if (output?.session_context === undefined) return {};
	const level = sessionContextLevelOf(output.session_context);
	const line = output.status_line;
	return {
		context: {
			level,
			...(level === "minimal" && typeof line === "string"
				? { statusLine: line }
				: {}),
		},
	};
}

function parseFound(stdout: string): AllowRead | undefined {
	const output = parseOutput(stdout);
	const authorization = output?.authorization;
	const key =
		typeof authorization === "string"
			? BEARER.exec(authorization)?.[1]
			: undefined;
	if (!output || !key) return undefined;
	const { repositories } = output;
	return {
		kind: "found",
		key,
		// 真偽値でない値は、送らない側で読む。
		omitsConfigAndUsage: output.omit_config_and_usage !== false,
		repositories: Array.isArray(repositories)
			? repositories.filter((item): item is string => typeof item === "string")
			: [],
		...withSendConfiguration(output.send_configuration),
		...(typeof output.notice === "string" ? { notice: output.notice } : {}),
		...withContext(output),
	};
}

const areBooleans = (value: unknown, keys: readonly string[]) =>
	isObject(value) &&
	Object.keys(value).length === keys.length &&
	keys.every((key) => typeof value[key] === "boolean");

function withSendConfiguration(value: unknown): {
	sendConfiguration?: SendConfiguration;
} {
	if (
		!isObject(value) ||
		Object.keys(value).length !== 3 ||
		!areBooleans(value.otlp, ["logs", "traces", "metrics"]) ||
		!areBooleans(value.content, ["prompts", "model_and_tools"]) ||
		typeof value.config_and_usage !== "boolean"
	)
		return {};
	return { sendConfiguration: value as SendConfiguration };
}

function parseRefusal(exitCode: number, stdout: string): AllowRead | undefined {
	const output = parseOutput(stdout);
	if (exitCode === EXIT_KEY_MISSING)
		return output?.result === "not_logged_in"
			? { kind: "notLoggedIn", ...withContext(output) }
			: undefined;
	if (exitCode !== EXIT_NOT_ALLOWED) return undefined;
	const message = output?.message;
	return {
		kind: "notAllowed",
		...(typeof message === "string" ? { message } : {}),
		...withContext(output),
	};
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
	// このpluginの版。CLIへ環境変数で渡す（client-collection-control.md「hookの送信」）。
	pluginVersion: string;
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
	pluginVersion,
}: ReaderOptions): (
	cwd: string,
	args: readonly string[],
	timeoutMs?: number,
) => Promise<ExecResult | undefined> {
	// PATHに無ければ、CLIの固定の場所のCLIをhook自身のNode.jsで起動する。PATHの`node`に依らない。
	const fixedCommandLine = async (args: readonly string[]) => {
		const entry = await readFixedEntry({ platform, env, homeDir });
		return entry === undefined
			? undefined
			: { file: execPath, args: [entry, ...args], verbatim: false };
	};
	return async (cwd, args, timeoutMs = HF_TIMEOUT_MS) => {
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
				: // 値を持つ引数（sessionの`cwd`、session ID、repository）は、cmd.exeが空白や`&`で分けないよう引用符で囲む。
					// 引用符で守れない文字（%、!、"、改行）を含む場合は起動しない。
					await commandLineFor(file, args, context, {
						quoteArgs: args.length > 1,
					});
		// hookの上限時間を、kernelのkeyringからSecret Serviceへ移す処理で使わせない（correlation.md「CLI」）。
		const start = (command: {
			file: string;
			args: string[];
			verbatim: boolean;
		}) =>
			exec(command.file, command.args, {
				timeoutMs,
				windowsVerbatimArguments: command.verbatim,
				env: {
					...env,
					HARNESSFORCE_NO_MIGRATE: "1",
					HARNESSFORCE_PLUGIN_VERSION: pluginVersion,
				},
			});
		if (!fromPath) {
			const fixed = await fixedCommandLine(args);
			return fixed && start(fixed);
		}
		const result = await start(fromPath);
		// correlation.md「実行環境」: miseのshimのように、PATHで見つけたものがNode.jsのscriptでなく、起動に失敗するかCLIの答えでない
		// 終了コードで終わったら、固定の場所のCLIで1回だけ起動し直す。上限時間で止めた起動は、hookの上限時間を超えるため起動し直さない。
		const keepsResult =
			result.ok ||
			result.timedOut === true ||
			(result.exitCode !== undefined &&
				ANSWER_EXIT_CODES.includes(result.exitCode));
		if (keepsResult || file === undefined) return result;
		if ((await nodeScriptFor(file, context)) !== undefined) return result;
		const fixed = await fixedCommandLine(args);
		return fixed ? start(fixed) : result;
	};
}

export function createAllowReader(
	options: ReaderOptions,
): (request: AllowRequest) => Promise<AllowRead> {
	const run = createHfRunner(options);
	return async (request) => {
		const { cwd, sessionId, agent = "claude_code" } = request;
		const repositories = (request.repositories ?? []).flatMap((repository) => [
			"--repository",
			repository,
		]);
		// 引数を配列の定数で書くのは、scripts/check-required-cli.mjsがpluginの起動するcommandとoptionをここから読むためである。
		const result = request.starts
			? await run(
					cwd,
					[
						"allow",
						"--agent",
						agent,
						"--session-start",
						"--session-id",
						sessionId,
						"--cwd",
						cwd,
					],
					SESSION_START_TIMEOUT_MS,
				)
			: await run(cwd, [
					"allow",
					"--agent",
					agent,
					"--session-id",
					sessionId,
					...repositories,
				]);
		if (!result) return { kind: "missing" };
		const found = result.ok ? parseFound(result.stdout) : undefined;
		if (found) return found;
		const { exitCode } = result;
		return (
			(exitCode !== undefined &&
				(parseRefusal(exitCode, result.stdout) ?? FAILURES[exitCode])) || {
				kind: "unreadable",
			}
		);
	};
}

// catch-layers.md「規則を作る処理」: hookの外のprocessとして起動し、終わりを待たない。`options.exec`には`startDetached`を渡す。
export function createRulesBuildStarter(
	options: ReaderOptions,
): (cwd: string) => Promise<void> {
	const run = createHfRunner(options);
	return async (cwd) => {
		await run(cwd, ["rules", "build", "--agent", "claude_code", "--cwd", cwd]);
	};
}

export const startDetached: ExecHf = async (file, args, options) => {
	// 起動できなくても、次のsessionがもう一度起動する。
	spawn(file, [...args], {
		env: options.env,
		detached: true,
		stdio: "ignore",
		windowsHide: true,
		windowsVerbatimArguments: options.windowsVerbatimArguments,
	})
		.on("error", () => {})
		.unref();
	return { ok: true, stdout: "" };
};

// client-collection-control.md「serverでの出来事」: hookがingestから受けた401をCLIへ渡す。結果は使わない。
export function createUnauthorizedReporter(
	options: ReaderOptions,
): (report: UnauthorizedReport) => Promise<void> {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, agent = "claude_code" }) => {
		await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			"--unauthorized",
		]);
	};
}

// pluginの`Stop`の送信を待つ上限。repositoryごとのWorkspaceへ、登録と作業位置をそれぞれ2秒の上限で送るため、開始の判定より
// 長くする。`Stop`のhookはasyncで、turnの終わりを待たせない。
const WORK_DELIVERY_TIMEOUT_MS = 15_000;

export type WorkDelivery = {
	// 無ければ`claude_code`。Grok BuildのTerminal UIのsessionは`grok_build`を渡す。
	agent?: NamedAgent;
	cwd: string;
	sessionId: string;
	statePath: string;
};
// CLIが送った結果。`missing`はCLIを起動できない、`unreadable`は答えを読めない（`--work-state`を知らない版のCLIを含む）。
export type WorkDelivered =
	"sent" | "unchanged" | "failed" | "unauthorized" | "missing" | "unreadable";

const WORK_RESULTS: readonly WorkDelivered[] = [
	"sent",
	"unchanged",
	"failed",
	"unauthorized",
];
const isWorkResult = (value: unknown): value is WorkDelivered =>
	WORK_RESULTS.some((result) => result === value);

// session-scope.md「作業の証拠」: 作業位置とcommitの記録のfileをCLIへ渡し、repositoryごとの判定のWorkspaceへ、そのWorkspaceの
// keyで送らせる。keyはCLIの外へ出さない。
export function createWorkDeliverer(
	options: ReaderOptions,
): (delivery: WorkDelivery) => Promise<WorkDelivered> {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, statePath, agent = "claude_code" }) => {
		const result = await run(
			cwd,
			[
				"allow",
				"--agent",
				agent,
				"--session-id",
				sessionId,
				"--work-state",
				statePath,
			],
			WORK_DELIVERY_TIMEOUT_MS,
		);
		if (!result) return "missing";
		if (!result.ok) return "unreadable";
		try {
			const value: unknown = JSON.parse(result.stdout);
			const answer = isObject(value) ? value.result : undefined;
			return isWorkResult(answer) ? answer : "unreadable";
		} catch {
			return "unreadable";
		}
	};
}

// client-collection-control.md「既存の端末の更新」: sessionの開始で返された選び直す手順を、利用者へ示したことをCLIへ渡す。
export function createNoticeShownReporter(
	options: ReaderOptions,
): (report: UnauthorizedReport) => Promise<void> {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, agent = "claude_code" }) => {
		await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			"--notice-shown",
		]);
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
					...(error?.killed ? { timedOut: true } : {}),
				}),
		);
	});

// agent-coverage.md「Claude Codeのcloud」: hookがCLIを見つけられるか。起動はしない。
export function createCliFinder(
	options: ReaderOptions,
): (cwd: string) => Promise<boolean> {
	const { platform, env, homeDir, processCwd, fs } = options;
	return async (cwd) =>
		(await findCommand("harnessforce", {
			platform,
			env,
			bases: [processCwd, cwd],
			...(fs ? { fs } : {}),
		})) !== undefined ||
		(await readFixedEntry({ platform, env, homeDir })) !== undefined;
}
