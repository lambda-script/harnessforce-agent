import { homedir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import {
	RESTART_FAILED_WARNING,
	warningOnlyOutput,
} from "@harnessforce/agent-core/hook-warning";
import { managedDirFor } from "@harnessforce/agent-core/managed";
import {
	enableLegacyMcpPlugin,
	isLegacyDeviceAt,
} from "@harnessforce/agent-core/mcp-plugin";
import {
	isPluginAutoUpdateEffective,
	isPluginPinned,
} from "@harnessforce/agent-core/plugin-auto-update";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import {
	relaunchWithoutRuntimeVariables,
	spawnSelf,
} from "@harnessforce/agent-core/process/runtime-env";
import {
	isTelemetryConfigured,
	otelHeadersHelperState,
} from "@harnessforce/agent-core/telemetry-settings";
import { runHook } from "./hook.js";
import { REQUIRED_CLI_VERSION } from "./required-cli-version.js";
import {
	createAllowReader,
	createCliVersionReader,
	createNoticeShownReporter,
	createUnauthorizedReporter,
	execHf,
} from "./user-key.js";

// buildがpackage.jsonの版と、接続先を与えたbuildかを埋め込む（build.mjs）。
declare const __HF_PLUGIN_VERSION__: string;
declare const __HF_DEV_BUILD__: boolean;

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

async function main(): Promise<void> {
	// stdinを読む前に確かめる。起動し直したprocessが同じstdinから入力を読む。
	const relaunch = await relaunchWithoutRuntimeVariables({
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
	const hfOptions = {
		platform: process.platform,
		env: process.env,
		exec: execHf,
		processCwd: process.cwd(),
		homeDir: homedir(),
		execPath: process.execPath,
		pluginVersion: __HF_PLUGIN_VERSION__,
	};
	// `harnessforce login`が書くuser settingsと同じfile（correlation.md「CLIの宛先の決め方」）。
	const userSettingsPath = join(
		absoluteEnv(process.env.CLAUDE_CONFIG_DIR) ?? join(homedir(), ".claude"),
		"settings.json",
	);
	await runHook(process.argv[2] ?? "", raw, {
		env: process.env,
		now: () => new Date(),
		// 実行時の変数を除くため起動し直した場合は、このprocessの開始から数える。差は予算の残りの0.5秒に収まる。
		processStartMs: performance.timeOrigin,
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
		readAllowance: createAllowReader(hfOptions),
		reportUnauthorized: createUnauthorizedReporter(hfOptions),
		reportNoticeShown: createNoticeShownReporter(hfOptions),
		requiredCliVersion: REQUIRED_CLI_VERSION,
		readCliVersion: createCliVersionReader(hfOptions),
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
		isLegacyDevice: () =>
			isLegacyDeviceAt({ userSettingsPath, homeDir: homedir() }),
	});
}

void main();
