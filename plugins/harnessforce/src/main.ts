import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
	cloudIngestBaseFor,
	isClaudeCodeCloud,
} from "@harnessforce/agent-core/cloud";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import {
	RESTART_FAILED_WARNING,
	warningOnlyOutput,
} from "@harnessforce/agent-core/hook-warning";
import { managedDirFor } from "@harnessforce/agent-core/managed";
import { enableLegacyMcpPlugin } from "@harnessforce/agent-core/mcp-plugin";
import {
	isPluginAutoUpdateEffective,
	isPluginPinned,
} from "@harnessforce/agent-core/plugin-auto-update";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import {
	relaunchThroughEnvProxy,
	relaunchWithoutRuntimeVariables,
	spawnSelf,
} from "@harnessforce/agent-core/process/runtime-env";
import { organizationFileFor } from "@harnessforce/agent-core/repository-rules/switch";
import {
	CLAUDE_MCP_SERVER,
	isClaudeMcpNotReady,
} from "@harnessforce/agent-core/self-count-guard";
import {
	isTelemetryConfigured,
	otelHeadersHelperState,
} from "@harnessforce/agent-core/telemetry-settings";
import { createCliInstaller } from "./cloud-cli.js";
import { grokHookEnv } from "./grok.js";
import { runHook } from "./hook.js";
import { NAMED_AGENTS, parseHookInput } from "./input.js";
import { REQUIRED_CLI_VERSION } from "./required-cli-version.js";
import {
	createAllowReader,
	createCliFinder,
	createCliVersionReader,
	createNoticeShownReporter,
	createRulesBuildStarter,
	createUnauthorizedReporter,
	createWorkDeliverer,
	execHf,
	startDetached,
} from "./user-key.js";

// buildがpackage.jsonの版と、接続先を与えたbuildかと、接続先を埋め込む（build.mjs）。
declare const __HF_PLUGIN_VERSION__: string;
declare const __HF_DEV_BUILD__: boolean;
declare const __HF_BUILD_URL__: string;

// hookの取り除いた値を戻す子プロセスは無い。受け取った値は子へ渡さない（correlation.md「Node.jsの実行時の変数」）。
delete process.env.HARNESSFORCE_RUNTIME_ENV;

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

// 読み手が先に閉じても（EPIPE）、未処理の例外で0以外のexit codeにしない。hookは常にexit 0で終える。
for (const stream of [process.stdout, process.stderr])
	stream.on("error", () => {});

// `claude mcp get`は1つのserverだけを確かめ、1.5秒ほどで終わる。SessionStartのtimeoutに収まる上限で打ち切る。
const MCP_STATUS_TIMEOUT_MS = 4000;
const readClaudeMcpNotReady = (): Promise<boolean> =>
	new Promise((resolve) => {
		execFile(
			"claude",
			["mcp", "get", CLAUDE_MCP_SERVER],
			{
				encoding: "utf8",
				timeout: MCP_STATUS_TIMEOUT_MS,
				killSignal: "SIGKILL",
				windowsHide: true,
			},
			(_error, stdout) => resolve(isClaudeMcpNotReady(stdout)),
		);
	});

async function main(): Promise<void> {
	// stdinを読む前に確かめる。起動し直したprocessが同じstdinから入力を読む。cloudのVMでは、proxyとCAの変数を残して
	// 環境のproxyを通す（agent-coverage.md「cloudの動作」）。
	const relaunch = isClaudeCodeCloud(process.env)
		? await relaunchThroughEnvProxy({ env: process.env, spawnSelf })
		: await relaunchWithoutRuntimeVariables({
				platform: process.platform,
				env: process.env,
				stash: false,
				spawnSelf,
			});
	if (relaunch.kind === "failed") {
		process.stderr.write(
			"harnessforce: session registration skipped (restart failed)\n",
		);
		process.stdout.write(warningOnlyOutput(RESTART_FAILED_WARNING));
	}
	if (relaunch.kind !== "not-needed") return;
	const raw = await readStdin().catch(() => "");
	const managedDir = managedDirFor(process.platform);
	// `harnessforce login`が書くuser settingsと同じfile（correlation.md「CLIの宛先の決め方」）。
	const userSettingsPath = join(
		absoluteEnv(process.env.CLAUDE_CONFIG_DIR) ?? join(homedir(), ".claude"),
		"settings.json",
	);
	// Grok BuildとAntigravityのhookは、agentを引数で名乗る（agent-coverage.md「Grok Build」「Antigravity」）。
	const namedAgent = NAMED_AGENTS.find((agent) => agent === process.argv[3]);
	const agent = parseHookInput(raw, process.env, namedAgent)?.agent;
	// この2つはuser settingsの`env`をhookへ渡さないため、送信先を読み足す。
	const env =
		agent !== undefined && agent !== "claude_code"
			? await grokHookEnv(process.env, { userSettingsPath, managedDir })
			: process.env;
	const hfOptions = {
		platform: process.platform,
		env,
		exec: execHf,
		processCwd: process.cwd(),
		homeDir: homedir(),
		execPath: process.execPath,
		pluginVersion: __HF_PLUGIN_VERSION__,
	};
	await runHook(process.argv[2] ?? "", raw, {
		namedAgent,
		env,
		now: () => new Date(),
		// 実行時の変数を除くため起動し直した場合は、このprocessの開始から数える。差は予算の残りの0.5秒に収まる。
		processStartMs: performance.timeOrigin,
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		cloudIngest: cloudIngestBaseFor(__HF_BUILD_URL__),
		git: createGitRunner({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			excludeTarget: true,
		}),
		fetch: (url, init) => fetch(url, init),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
		homeDir: homedir(),
		managedDir,
		organizationFile: organizationFileFor(process.platform),
		startRulesBuild: createRulesBuildStarter({
			...hfOptions,
			exec: startDetached,
		}),
		readAllowance: createAllowReader(hfOptions),
		reportUnauthorized: createUnauthorizedReporter(hfOptions),
		reportNoticeShown: createNoticeShownReporter(hfOptions),
		deliverWork: createWorkDeliverer(hfOptions),
		requiredCliVersion: REQUIRED_CLI_VERSION,
		readCliVersion: createCliVersionReader(hfOptions),
		nodeVersion: process.versions.node,
		hasCli: createCliFinder(hfOptions),
		startCliInstall: createCliInstaller({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			homeDir: homedir(),
			execPath: process.execPath,
		}),
		isMcpNotReady: readClaudeMcpNotReady,
		isTelemetryConfigured: () =>
			isTelemetryConfigured({ userSettingsPath, managedDir }),
		isOtelHeadersHelperRunnable: async (cwd) =>
			(await otelHeadersHelperState({
				userSettingsPath,
				context: {
					platform: process.platform,
					env: process.env,
					homeDir: homedir(),
				},
				lookup: {
					platform: process.platform,
					env: process.env,
					bases: [process.cwd(), cwd],
				},
			})) !== "unresolved",
		client: {
			component: "claude-code-plugin",
			version: __HF_PLUGIN_VERSION__,
			dev: __HF_DEV_BUILD__,
		},
		isPluginAutoUpdateEffective: (cwd) =>
			isPluginAutoUpdateEffective({
				userSettingsPath,
				managedDir,
				projectDir: absoluteEnv(process.env.CLAUDE_PROJECT_DIR) ?? cwd,
				env: process.env,
			}),
		isPluginPinned: () => isPluginPinned(userSettingsPath),
		enableLegacyMcpPlugin: () =>
			enableLegacyMcpPlugin({ userSettingsPath, homeDir: homedir() }),
	});
	// 環境のproxyを通した要求は、送信を打ち切った後もproxyへの接続が残り、processが終わらない。Claude Codeの`timeout`で
	// 終了させられると出力を失うため、出力を書き終えたら終わる。
	if (isClaudeCodeCloud(process.env))
		process.stdout.write("", () => process.exit(0));
}

void main();
