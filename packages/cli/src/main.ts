import { createRequire } from "node:module";
import { isAbsolute, resolve } from "node:path";
import {
	type ClientIdentity,
	recordingFetch,
} from "@harnessforce/agent-core/client-update";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Fetch } from "@harnessforce/agent-core/types";
import type { AgentProcess, ReadProcess } from "./allow/agent-process.js";
import type { Agent } from "./allow/choices.js";
import {
	allowCommand,
	checkCommand,
	EXIT_KEY_MISSING,
	parseAllowArgs,
	parseCheckArgs,
} from "./allow/command.js";
import { migrateDeviceSettings } from "./allow/migrate.js";
import { migrateCodexConfig } from "./allow/migrate-codex.js";
import {
	isSendingBlocked,
	noticeUpdate,
	readCliUpdateState,
	updateStatePath,
} from "./client-update.js";
import { collectCommand, parseCollectArgs } from "./collect/command.js";
import type { ExecGit } from "./collect/setup.js";
import {
	collectionConfig,
	parseCollectionConfigArgs,
} from "./config/collection.js";
import {
	configGet,
	configGetRecordings,
	configSet,
	configSetRecordings,
	parseConfigArgs,
} from "./config/command.js";
import {
	parsePluginAutoUpdateArgs,
	pluginAutoUpdateCommand,
} from "./config/plugin-auto-update.js";
import { isPresetName } from "./config/presets.js";
import {
	ensureForwarderOnWindows,
	localOtelHeaders,
} from "./forward/helper.js";
import type { PeerLookup } from "./forward/peer.js";
import { type ForwardDeps, runForwarder } from "./forward/server.js";
import {
	EXIT_USAGE,
	givenTwice,
	resolveHelp,
	topLevelError,
	unexpectedArgument,
	unknownCommand,
	usageError,
} from "./help.js";
import { preToolUseHook } from "./hook/pre-tool-use.js";
import { sessionStart } from "./hook/session-start.js";
import { sessionWaitHook } from "./hook/session-wait.js";
import { subagentStart } from "./hook/subagent-start.js";
import { userPromptSubmit } from "./hook/user-prompt-submit.js";
import { workLocationHook } from "./hook/work-location.js";
import { parseImportArgs } from "./import/args.js";
import { type ImportDeps, importCommand } from "./import/command.js";
import {
	type InsightsCommandDeps,
	insightsCommand,
} from "./insights/insights.js";
import { linkCommand, parseLinkArgs } from "./link/command.js";
import { type LoginArgs, type LoginDeps, login } from "./login/login.js";
import { logoutCommand } from "./logout/command.js";
import { otelHeaders } from "./otel-headers.js";
import { parseRecordingsArgs, recordingsUpload } from "./recordings/command.js";
import { RULES_BUILD_ENV, type RunRulesAgent } from "./rules/agents.js";
import { parseRulesArgs, rulesBuild } from "./rules/build.js";
import {
	type RunArgs,
	type RunDeps,
	runIssue,
	runWithoutHarnessforce,
} from "./run/run.js";
import { parseSessionArgs, sessionCommand } from "./session/command.js";
import type { AgentRun } from "./shared/agent-plugins.js";
import { fixedCliContext } from "./shared/fixed-cli.js";
import { CONFIG_MESSAGES, LOGIN_MESSAGES } from "./shared/messages.js";
import type { AgentVersionReader } from "./status/agent-versions.js";
import type { CodexHooksReader } from "./status/codex-hooks.js";
import { parseStatusArgs, statusCommand } from "./status/command.js";
import type { HookCliReader } from "./status/hook-cli.js";
import {
	type StatusLineDeps,
	statusLineCommand,
} from "./status-line/command.js";
import { topCommand } from "./top/command.js";
import type { TopIo } from "./top/io.js";

// harnessforce insightsはharnessforce importと同じgitの呼び出しの上限でcwdのrepositoryを求める。
// managedDirはharnessforce otel-headersがWorkspace用のkeyを読むfileと、harnessforce runが構成を集めるmanagedの基点のdirectory。
// harnessforce importはgitの呼び出しの上限がharnessforce runと異なるため、別のrunnerをimportGitで受け取る。
export type CliDeps = LoginDeps &
	RunDeps &
	Omit<ImportDeps, "git" | "now"> & {
		importGit: ImportDeps["git"];
		readStdin: InsightsCommandDeps["readStdin"];
		top: TopIo;
		// hookが使うgit。hookのprocessの現在のdirectoryとsessionのrepositoryの外から解決する。
		hookGit: RunGit;
		// Codexのhookが作業位置の記録を置くOSの一時directory。
		hookTmpDir: string;
		// このCLIを起動したNode.jsの版。修正前の版なら、statusとCodexのhookが更新の案内の1行を示す。
		nodeVersion: string;
		// Codexのsystemの置き場所。Codexのhookが構成を集める（correlation.md「Codexの構成の収集」）。
		codexManagedDir: string | undefined;
		// stdoutを閉じ、書いた分が渡るのを待つ。otel-headersが出力の後に処理を続ける前に呼ぶ。
		endStdout: () => Promise<void>;
		// 実行中の`harnessforce`の絶対path。`harnessforce insights schedule`が使う。
		selfPath: string;
		// 接続先を与えたbuild（npmへ配らない）。`User-Agent`に`-dev`を付ける（client-updates.md「版の申告」）。
		devBuild: boolean;
		// `harnessforce status`が端末のclaudeとcodexの版を読む。
		agentVersion: AgentVersionReader;
		// `harnessforce status`が、Codexの信頼していないhookを尋ねる。
		codexHooks: CodexHooksReader;
		// `claude plugin`と`codex plugin`を起動する（loginのMCP serverのplugin、pluginの版の固定）。
		agentRun: AgentRun;
		// `harnessforce status`が、pluginのhookと同じ規則でCLIを探して版を読む。
		hookCli: HookCliReader;
		// 自身を、端末から切り離した背景のprocessとして起動する（許可の写しの取得）。
		spawnBackground: (args: readonly string[]) => void;
		// `harnessforce rules build`が利用者のagentを起動する。
		runRulesAgent: RunRulesAgent;
		// 自身の祖先のagentのprocess。`harnessforce otel-headers`が判定を再利用する単位。
		agentProcess: () => Promise<AgentProcess | undefined>;
		// CodexにHarnessforceのMCP serverが設定されているのに、ログインしていないか。読めない、設定が無い、ログイン済みならfalse。
		isMcpNotReady: () => Promise<boolean>;
		// 転送口が、processの開始の時刻と接続の相手のprocessを読む。
		readProcess: ReadProcess;
		peerLookup: PeerLookup;
		// `harnessforce collect`: このprocessのpid、pidのprocessが動いているか、`git config --global`の読み書き、常駐の起動。
		pid: number;
		isAlive: (pid: number) => boolean;
		execGit: ExecGit;
		spawnWatcher: () => void;
		runStatusLine: StatusLineDeps["runStatusLine"];
	};

// src（test）とdist（公開物）のどちらから読んでも、1つ上がpackage.jsonになる。
const { version } = createRequire(import.meta.url)("../package.json") as {
	version: string;
};

// client-updates.md「送信の停止」: CLIの状態のfileがunsupportedの間、keyを出力しない終了コード。
const EXIT_CLIENT_UNSUPPORTED = 5;
// correlation.md「CLI」: otel-headersの終了コードはClaude Codeとhookとの契約で、3、4、5以外の失敗は1とする。
const EXIT_OTEL_HEADERS_OTHER = 1;
// hookの引数の誤り。agentのhookはexit 2を処理を止める合図として扱うため、2を使わない。
const EXIT_HOOK_USAGE = 1;
// hookが呼ぶ判定のcommandの引数の誤りも、同じ理由で2を使わない。
const EXIT_ALLOW_USAGE = 1;

// 受け付けない引数の理由。
type ArgError = { error: string };

const twice = (flag: string): ArgError => ({ error: givenTwice(flag) });
const needsValue = (flag: string): ArgError => ({
	error: `"${flag}" needs a value`,
});

// `harnessforce otel-headers`の引数。`--local`はCodexの`headers_helper`（correlation.md「Codexのheaders helper」）。
// `--agent codex`は前の版の`config.toml`が書いたcommandで、常に終了コード3で終わる。
function parseOtelHeadersArgs(
	args: readonly string[],
): { kind: "claude_code" | "local" | "retired" } | ArgError {
	const [first, value, extra] = args;
	if (first === undefined) return { kind: "claude_code" };
	if (first === "--local") {
		if (value !== undefined) return { error: unexpectedArgument(value) };
		return { kind: "local" };
	}
	if (first !== "--agent") return { error: unexpectedArgument(first) };
	if (value === undefined) return needsValue(first);
	if (value !== "codex") return { error: unexpectedArgument(value) };
	if (extra === "--agent") return twice(extra);
	if (extra !== undefined) return { error: unexpectedArgument(extra) };
	return { kind: "retired" };
}

// `harnessforce forward`の引数。`--started-by`は起動した経路で、健全性の確かめの応答に含める。
function parseForwardArgs(
	args: readonly string[],
): { startedBy: string } | ArgError {
	const [flag, value, extra] = args;
	if (flag === undefined) return { startedBy: "manual" };
	if (flag !== "--started-by") return { error: unexpectedArgument(flag) };
	if (value === undefined) return needsValue(flag);
	if (!/^[A-Za-z][A-Za-z ]{0,31}$/.test(value))
		return { error: '"--started-by" has an unsupported value' };
	if (extra !== undefined) return { error: unexpectedArgument(extra) };
	return { startedBy: value };
}

// `harnessforce link`が、login済みでない端末で行う`harnessforce login`の認証（client-collection-control.md「repositoryの紐付け」の手順1）。
// 引数なしの`harnessforce login`と同じく、構成を選んでいない対話できる端末では構成の画面で聞く。
const LINK_LOGIN_ARGS: LoginArgs = {
	url: undefined,
	port: undefined,
	noPluginAutoUpdate: false,
	isDryRun: false,
	choices: {},
	projects: undefined,
	pluginVersion: undefined,
	isConnectOnly: false,
	target: undefined,
};

// `harnessforce login`の引数。--portの値は1〜65535の整数（correlation.md「CLI」）。
// --urlは検証者と開発者の接続先の上書きで、利用者向けのUSAGEには載せない。
function parseLoginArgs(args: readonly string[]): LoginArgs | ArgError {
	let url: string | undefined;
	let port: number | undefined;
	let noPluginAutoUpdate = false;
	let pluginVersion: string | undefined;
	let isDryRun = false;
	let isConnectOnly = false;
	let projects: string[] | undefined;
	let agent: Agent | undefined;
	let configDir: string | undefined;
	const choices: LoginArgs["choices"] = {};
	const onOff = {
		"--send-content": "send_content",
		"--mcp": "mcp",
		"--usage-limits": "send_usage_limits",
	} as const;
	for (let i = 0; i < args.length; ) {
		const arg = args[i] as string;
		const value = args[i + 1];
		if (arg === "--url") {
			if (url !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			url = value;
			i += 2;
			continue;
		}
		if (arg === "--port") {
			if (port !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			const parsed = /^\d+$/.test(value) ? Number(value) : 0;
			if (parsed < 1 || parsed > 65535)
				return { error: '"--port" must be an integer from 1 to 65535' };
			port = parsed;
			i += 2;
			continue;
		}
		if (arg === "--no-plugin-auto-update") {
			if (noPluginAutoUpdate) return twice(arg);
			noPluginAutoUpdate = true;
			i += 1;
			continue;
		}
		if (arg === "--plugin-version") {
			if (pluginVersion !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			// releaseのtagの版。tagの名前とGitHubのURLへそのまま入るため、npmの版の形だけを受け付ける。
			if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(value))
				return { error: '"--plugin-version" must be a version such as 1.2.3' };
			pluginVersion = value;
			i += 2;
			continue;
		}
		if (arg === "--dry-run") {
			if (isDryRun) return twice(arg);
			isDryRun = true;
			i += 1;
			continue;
		}
		if (arg === "--connect-only") {
			if (isConnectOnly) return twice(arg);
			isConnectOnly = true;
			i += 1;
			continue;
		}
		if (arg === "--preset") {
			if (choices.preset !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			if (!isPresetName(value))
				return { error: '"--preset" must be metadata or team' };
			choices.preset = value;
			i += 2;
			continue;
		}
		if (arg === "--projects") {
			if (projects !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			const keys = value.split(",").map((key) => key.trim());
			if (keys.some((key) => key === ""))
				return { error: '"--projects" needs Project keys separated by commas' };
			projects = keys;
			i += 2;
			continue;
		}
		if (arg === "--agent") {
			if (agent !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			if (value !== "claude_code" && value !== "codex")
				return { error: '"--agent" must be claude_code or codex' };
			agent = value;
			i += 2;
			continue;
		}
		if (arg === "--config-dir") {
			if (configDir !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			if (!isAbsolute(value))
				return { error: '"--config-dir" must be an absolute path' };
			configDir = resolve(value);
			i += 2;
			continue;
		}
		if (
			arg === "--send-content" ||
			arg === "--mcp" ||
			arg === "--usage-limits"
		) {
			const choice = onOff[arg];
			if (choices[choice] !== undefined) return twice(arg);
			if (value === undefined) return needsValue(arg);
			if (value !== "on" && value !== "off")
				return { error: `"${arg}" must be on or off` };
			choices[choice] = value === "on";
			i += 2;
			continue;
		}
		return { error: unexpectedArgument(arg) };
	}
	// 接続だけを行うloginは、agentの設定を決める選択を受け付けない。
	const choiceFlag = [
		...(choices.preset === undefined ? [] : ["--preset"]),
		...(projects === undefined ? [] : ["--projects"]),
		...(choices.send_content === undefined ? [] : ["--send-content"]),
		...(choices.mcp === undefined ? [] : ["--mcp"]),
		...(choices.send_usage_limits === undefined ? [] : ["--usage-limits"]),
		...(pluginVersion === undefined ? [] : ["--plugin-version"]),
		...(isDryRun ? ["--dry-run"] : []),
	][0];
	if (isConnectOnly && choiceFlag !== undefined)
		return {
			error: `"--connect-only" cannot be used with "${choiceFlag}"`,
		};
	if (configDir !== undefined && agent === undefined)
		return { error: '"--config-dir" needs "--agent"' };
	// 1つのagentのloginは、端末の選択（構成、本文、MCP server、Project）を変えない。`--preset`はconfig directoryの構成である。
	const deviceFlag = [
		...(isConnectOnly ? ["--connect-only"] : []),
		...(projects === undefined ? [] : ["--projects"]),
		...(choices.send_content === undefined ? [] : ["--send-content"]),
		...(choices.mcp === undefined ? [] : ["--mcp"]),
		...(choices.send_usage_limits === undefined ? [] : ["--usage-limits"]),
	][0];
	if (agent !== undefined && deviceFlag !== undefined)
		return { error: `"--agent" cannot be used with "${deviceFlag}"` };
	if (agent !== undefined && configDir === undefined && choices.preset)
		return { error: '"--preset" with "--agent" needs "--config-dir"' };
	return {
		url,
		port,
		noPluginAutoUpdate,
		pluginVersion,
		isDryRun,
		choices,
		projects,
		isConnectOnly,
		target: agent === undefined ? undefined : { agent, configDir },
	};
}

// `harnessforce run`の引数。`--`より後ろはagentとその引数としてそのまま渡す。
function parseRunArgs(args: readonly string[]): RunArgs | ArgError {
	const [flag, issue, separator, agent, ...agentArgs] = args;
	if (flag !== "--issue")
		return {
			error:
				flag?.startsWith("-") && flag !== "--"
					? unexpectedArgument(flag)
					: 'missing "--issue <identifier>"',
		};
	if (issue === undefined || issue === "--")
		return { error: '"--issue" needs an Issue identifier' };
	if (separator?.startsWith("-") && separator !== "--")
		return { error: unexpectedArgument(separator) };
	if (separator !== "--")
		return { error: 'missing "--" before the agent command' };
	if (!agent) return { error: 'missing the agent command after "--"' };
	return { issue, agent, agentArgs };
}

// 転送口の起動した経路としてlogと`harnessforce status`に示す、Codexのhookのevent名。
const HOOK_EVENT_NAMES = {
	"session-start": "SessionStart",
	"user-prompt-submit": "UserPromptSubmit",
	"subagent-start": "SubagentStart",
	"pre-tool-use": "PreToolUse",
	"post-tool-use": "PostToolUse",
	stop: "Stop",
} as const;

const isArgError = (parsed: object): parsed is ArgError => "error" in parsed;

// 祖先のprocessの読み取りは、Windowsでは1段ごとにPowerShellを起動する。1回の実行で1度だけ辿る。
const once = <T>(read: () => Promise<T>) => {
	let result: Promise<T> | undefined;
	return () => {
		result ??= read();
		return result;
	};
};

export async function run(
	argv: readonly string[],
	deps: CliDeps,
): Promise<number> {
	const help = resolveHelp(argv);
	if (help !== undefined) {
		if ("err" in help) {
			deps.stderr(help.err);
			return EXIT_USAGE;
		}
		deps.stdout(help.out);
		return 0;
	}
	const [command, ...rest] = argv;
	const fail = (text: string, code = EXIT_USAGE) => {
		deps.stderr(text);
		return code;
	};
	if (command === "--version") {
		if (rest.length > 0)
			return fail(topLevelError(unexpectedArgument(rest[0] as string)));
		deps.stdout(`${version}\n`);
		return 0;
	}
	const client: ClientIdentity = {
		component: "cli",
		version,
		dev: deps.devBuild,
	};
	// Harnessforceへの要求に版を申告し、応答の更新の状態を保存する。
	const cli: CliDeps = {
		...deps,
		fetch: recordingFetch(
			deps.fetch,
			client,
			updateStatePath(deps.homeDir),
			deps.now,
		),
	};
	const updateDeps = { ...cli, client };
	const unsupported = async () =>
		(await readCliUpdateState(deps.homeDir, version))?.status === "unsupported";
	// 送信を伴うcommandは、unsupportedの間は何も送らずに終え、終えた後に更新の状態を1行示す。
	const guarded = async (command: () => Promise<number>) => {
		if (await isSendingBlocked(updateDeps)) {
			await noticeUpdate(updateDeps);
			return 1;
		}
		const code = await command();
		await noticeUpdate(updateDeps);
		return code;
	};
	// 送る直前にだけ更新の状態を確かめ、unsupportedの間はHarnessforceへ送らない。端末の設定の書き換えは止めない。
	// `config set send-content off`は通信しないため、確かめもしない。
	let blocked: Promise<boolean> | undefined;
	const gatedFetch: Fetch = async (url, init) => {
		blocked ??= isSendingBlocked(updateDeps);
		if (await blocked)
			throw new Error("sending is stopped while this version is unsupported");
		return cli.fetch(url, init);
	};
	const noticed = async (command: () => Promise<number>) => {
		const code = await command();
		await noticeUpdate(updateDeps);
		return code;
	};
	// agent-coverage.md「cloudの動作」: 端末の設定の移行より前に分ける。cloudの動作の印が無い端末では何も変えない。
	if (command === "collect") {
		const collectArgs = parseCollectArgs(rest);
		if ("error" in collectArgs)
			return fail(usageError(command, collectArgs.error));
		return collectCommand(collectArgs, {
			...cli,
			git: cli.hookGit,
			self: cli.forwardSelf,
			isUnsupported: unsupported,
		});
	}
	// Claude Codeが表示の更新のたびに起動するため、端末の設定の移行も通信もせずに終える。
	if (command === "status-line") {
		const [extra] = rest;
		if (extra !== undefined)
			return fail(usageError(command, unexpectedArgument(extra)));
		return statusLineCommand(cli);
	}
	// この仕様より前の端末の`config.json`を、どのcommandでも最初の実行で今の形へ移す
	// （client-collection-control.md「既存の端末の更新」）。失敗しても、commandの結果を変えない。
	await migrateDeviceSettings(deps.env, deps.homeDir).catch(() => undefined);
	// この仕様より前のloginがCodexへ書いた`[otel]`を、転送口へ向ける値に置き換える。`config.json`の移行の後に行う。
	// loginとlogoutは自分で`config.toml`を書き換えるため、その前には置き換えない（失敗したlogoutが何も変えないため）。
	if (command !== "login" && command !== "logout")
		await migrateCodexConfig({
			env: deps.env,
			homeDir: deps.homeDir,
			platform: deps.platform,
			now: deps.now,
			isPortFree: deps.isPortFree,
			context: fixedCliContext(deps),
		}).catch(() => undefined);
	// 判定の入力。hookとhelperはsessionのrepositoryのdirectoryで動くため、gitはhookと同じ解決を使う。
	const allowDeps = async () => ({
		...cli,
		fetch: gatedFetch,
		git: cli.hookGit,
		now: () => cli.now().getTime(),
		isClientUnsupported: await unsupported(),
	});
	// 引数を取らないcommandに余分な引数がある。
	const [extra] = rest;
	if (command === "logout" && extra !== undefined)
		return fail(usageError(command, unexpectedArgument(extra)));
	if (command === "otel-headers") {
		const otelArgs = parseOtelHeadersArgs(rest);
		if ("error" in otelArgs)
			return fail(usageError(command, otelArgs.error), EXIT_OTEL_HEADERS_OTHER);
		// 状態のfileを読むだけで通信しない。古いCLIが利用者用のIngestKeyをClaude CodeとCodexのOTLPへ渡し続けないためである。
		if (await unsupported()) return EXIT_CLIENT_UNSUPPORTED;
		// 前の版の`config.toml`がkeyを直接Codexへ渡すために書いたcommand。keychainを読まず、Codexはkeyを受け取らずに送信を止める。
		if (otelArgs.kind === "retired") {
			cli.stderr(`${LOGIN_MESSAGES.codexRetiredHelper}\n`);
			return EXIT_KEY_MISSING;
		}
		if (otelArgs.kind === "local")
			return localOtelHeaders({
				env: cli.env,
				homeDir: cli.homeDir,
				platform: cli.platform,
				now: cli.now,
				sleep: cli.sleep,
				agentProcess: cli.agentProcess,
				self: cli.forwardSelf,
				stdout: cli.stdout,
			});
		return otelHeaders(await allowDeps());
	}
	if (command === "forward") {
		const forwardArgs = parseForwardArgs(rest);
		if ("error" in forwardArgs)
			return fail(
				usageError(command, forwardArgs.error),
				EXIT_OTEL_HEADERS_OTHER,
			);
		const forwardDeps: ForwardDeps = {
			env: cli.env,
			homeDir: cli.homeDir,
			defaultUrl: cli.defaultUrl,
			platform: cli.platform,
			keychain: cli.keychain,
			fetch: cli.fetch,
			now: cli.now,
			sleep: cli.sleep,
			readProcess: cli.readProcess,
			peerLookup: cli.peerLookup,
			isUnsupported: unsupported,
			startedBy: forwardArgs.startedBy,
		};
		return runForwarder(forwardDeps);
	}
	if (command === "allow") {
		const allowArgs = parseAllowArgs(rest);
		if ("error" in allowArgs)
			return fail(usageError(command, allowArgs.error), EXIT_ALLOW_USAGE);
		// 状態のfileを読むだけで通信しない。古いCLIが利用者用のIngestKeyをhookへ渡し続けないためである。
		if (allowArgs.kind !== "refresh" && (await unsupported()))
			return EXIT_CLIENT_UNSUPPORTED;
		return allowCommand(allowArgs, await allowDeps());
	}
	if (command === "check") {
		const checkArgs = parseCheckArgs(rest);
		if ("error" in checkArgs) return fail(usageError(command, checkArgs.error));
		return noticed(async () =>
			checkCommand(checkArgs, { ...(await allowDeps()), git: cli.git }),
		);
	}
	if (command === "session") {
		const sessionArgs = parseSessionArgs(rest);
		if ("error" in sessionArgs)
			return fail(usageError(command, sessionArgs.error));
		return noticed(async () =>
			sessionCommand(sessionArgs, {
				...(await allowDeps()),
				git: cli.git,
				managedDir: cli.managedDir,
			}),
		);
	}
	if (command === "recordings") {
		const recordingsArgs = parseRecordingsArgs(rest);
		if ("error" in recordingsArgs)
			return fail(usageError(command, recordingsArgs.error));
		// `send-recordings`がoffの端末は更新の状態の確かめも通信しないため、`guarded`を通さない。
		return recordingsUpload(recordingsArgs, {
			...(await allowDeps()),
			git: cli.git,
			defaultUrl: cli.defaultUrl,
		});
	}
	if (command === "link") {
		const linkArgs = parseLinkArgs(rest);
		if ("error" in linkArgs) return fail(usageError(command, linkArgs.error));
		return guarded(async () =>
			linkCommand(linkArgs, {
				...(await allowDeps()),
				git: cli.git,
				managedDir: cli.managedDir,
				login: () => login(LINK_LOGIN_ARGS, cli),
			}),
		);
	}
	if (command === "import") {
		const importArgs = parseImportArgs(rest);
		if ("error" in importArgs)
			return fail(usageError(command, importArgs.error));
		return guarded(() =>
			importCommand(importArgs, {
				...cli,
				git: cli.importGit,
				now: () => cli.now().getTime(),
			}),
		);
	}
	if (command === "logout")
		return noticed(() =>
			logoutCommand({
				...cli,
				fetch: gatedFetch,
				now: () => cli.now().getTime(),
			}),
		);
	if (command === "config") {
		// correlation.md「端末の本文の送信の設定」: 引数の誤りは、何も変えずにこの1行で答える。
		const configArgs = parseConfigArgs(rest);
		const pluginArgs = parsePluginAutoUpdateArgs(rest);
		if (pluginArgs)
			return noticed(() => pluginAutoUpdateCommand(pluginArgs, cli));
		const collectionArgs = configArgs
			? undefined
			: parseCollectionConfigArgs(rest);
		if (collectionArgs) return collectionConfig(collectionArgs, cli);
		if (!configArgs) return fail(`${CONFIG_MESSAGES.usage}\n`);
		if (configArgs.kind === "get") return configGet(cli);
		if (configArgs.kind === "get-recordings") return configGetRecordings(cli);
		const set = configArgs.kind === "set" ? configSet : configSetRecordings;
		return noticed(() =>
			set(configArgs.value, {
				...cli,
				fetch: gatedFetch,
				now: () => cli.now().getTime(),
			}),
		);
	}
	if (command === "status") {
		// 引数の誤りは、更新の状態によらず使い方で答える。
		const status = parseStatusArgs(rest);
		if (typeof status === "string") return fail(usageError("status", status));
		return guarded(() =>
			statusCommand(status, {
				...cli,
				git: cli.importGit,
				now: () => cli.now().getTime(),
				cliVersion: version,
				nodeVersion: cli.nodeVersion,
			}),
		);
	}
	if (command === "rules") {
		const rulesArgs = parseRulesArgs(rest);
		if (!rulesArgs)
			return fail(
				usageError(command, "expected build --agent claude_code|codex"),
			);
		return rulesBuild(rulesArgs, cli);
	}
	if (command === "insights")
		return guarded(() =>
			insightsCommand(rest, {
				...cli,
				git: cli.importGit,
				now: () => cli.now().getTime(),
			}),
		);
	if (command === "hook") {
		// catch-layers.md「自身のtelemetryを数えない」: 規則を作るagentのsessionは、何も送らず何も出力しない。
		if (cli.env[RULES_BUILD_ENV]) return 0;
		const [event, ...hookExtra] = rest;
		const hookDeps = {
			env: cli.env,
			homeDir: cli.homeDir,
			managedDir: cli.managedDir,
			managedFile: cli.managedFile,
			now: cli.now,
			git: cli.hookGit,
			fetch: cli.fetch,
			keychain: cli.keychain,
			readStdin: cli.readStdin,
			stdout: cli.stdout,
			stderr: cli.stderr,
			client,
			defaultUrl: cli.defaultUrl,
			hookTmpDir: cli.hookTmpDir,
			nodeVersion: cli.nodeVersion,
			codexManagedDir: cli.codexManagedDir,
			sleep: cli.sleep,
			spawnBackground: cli.spawnBackground,
			agentProcess: once(cli.agentProcess),
			isMcpNotReady: cli.isMcpNotReady,
		};
		const hookUsage = (reason: string) =>
			fail(usageError("hook", reason), EXIT_HOOK_USAGE);
		if (event === undefined) return hookUsage("missing the hook event");
		if (
			event !== "session-start" &&
			event !== "user-prompt-submit" &&
			event !== "subagent-start" &&
			event !== "pre-tool-use" &&
			event !== "post-tool-use" &&
			event !== "stop" &&
			event !== "session-wait"
		)
			return hookUsage(`unknown hook event "${event}"`);
		const [unexpected] = hookExtra;
		if (unexpected !== undefined)
			return hookUsage(unexpectedArgument(unexpected));
		// 待ちのhookはtoolのたびに起動するため、転送口を確かめない。同じeventの他のhookが起動する。
		if (event === "session-wait") return sessionWaitHook(hookDeps);
		// Windowsでは、Codexのhookが転送口を起動する。helperは起動できないためである（client-collection-control.md「転送口の起動」）。
		// 何も出力せず、処理の始めに行う。
		await ensureForwarderOnWindows(
			{
				env: cli.env,
				homeDir: cli.homeDir,
				platform: cli.platform,
				now: cli.now,
				sleep: cli.sleep,
				self: cli.forwardSelf,
				isUnsupported: unsupported,
			},
			HOOK_EVENT_NAMES[event],
		).catch(() => undefined);
		if (event === "session-start") return sessionStart(hookDeps);
		if (event === "user-prompt-submit") return userPromptSubmit(hookDeps);
		if (event === "subagent-start") return subagentStart(hookDeps);
		if (event === "pre-tool-use") return preToolUseHook(hookDeps);
		return workLocationHook(event, hookDeps);
	}
	if (command === "top")
		return topCommand(rest, {
			homeDir: cli.homeDir,
			managedDir: cli.managedDir,
			env: cli.env,
			stdout: cli.stdout,
			stderr: cli.stderr,
			now: () => cli.now().getTime(),
			git: cli.importGit,
			top: cli.top,
		});
	if (command === "login") {
		const loginArgs = parseLoginArgs(rest);
		if (isArgError(loginArgs))
			return fail(usageError("login", loginArgs.error));
		return guarded(() => login(loginArgs, cli));
	}
	if (command === "run") {
		const runArgs = parseRunArgs(rest);
		if (isArgError(runArgs)) return fail(usageError("run", runArgs.error));
		// agentの実行は止めず、Harnessforceのための環境を付けずに起動する（client-updates.md「送信の停止」）。
		if (await isSendingBlocked(updateDeps)) {
			await noticeUpdate(updateDeps);
			return runWithoutHarnessforce(runArgs, cli);
		}
		await noticeUpdate(updateDeps);
		return runIssue(runArgs, cli);
	}
	return fail(unknownCommand(command as string));
}
