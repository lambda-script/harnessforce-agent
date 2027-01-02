import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env } from "@harnessforce/agent-core/types";
import { usingHarnessforceBody } from "@harnessforce/agent-core/using-harnessforce";
import {
	ConfigSnapshotSchema,
	SessionRegistrationSchema,
	SessionUsageSummarySchema,
} from "@harnessforce/semconv";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import type { InstallRequest } from "../src/cloud-cli.js";
import type { HookDeps } from "../src/hook.js";
import type {
	AllowRead,
	AllowRequest,
	UnauthorizedReport,
	WorkDelivered,
	WorkDelivery,
} from "../src/user-key.js";

type UserKeyAnswer =
	| Exclude<AllowRead, { kind: "found" }>
	| (Omit<
			Extract<AllowRead, { kind: "found" }>,
			"omitsConfigAndUsage" | "repositories"
	  > & {
			omitsConfigAndUsage?: boolean;
			repositories?: string[];
	  });

// 送信内容を、本体が検証に使う公開schemaで確かめる。
export const isRegistration = compileSchema(SessionRegistrationSchema);
export const isConfigSnapshot = compileSchema(ConfigSnapshotSchema);
export const isUsageSummary = compileSchema(SessionUsageSummarySchema);

export const REPO = {
	cwd: "/work/web",
	remote: "git@github.com:Acme/Web.git",
	branch: "eng-42-login",
	commit: "3f786850e387550fdab836ed7e6dc881de23001b",
};

// overridesは呼び出しのたびに読むため、testの途中で書き換えるとgitの状態の変化を表せる。
export function fakeGit(
	overrides: Record<string, string | undefined> = {},
): RunGit {
	const defaults: Record<string, string | undefined> = {
		"rev-parse --is-inside-work-tree": "true",
		remote: "origin",
		"remote get-url origin": REPO.remote,
		"symbolic-ref --quiet --short HEAD": REPO.branch,
		"rev-parse --verify --quiet HEAD": REPO.commit,
	};
	return async (cwd, args) => {
		if (cwd !== REPO.cwd) return undefined;
		const key = args.join(" ");
		return key in overrides ? overrides[key] : defaults[key];
	};
}

export type HarnessOptions = {
	status?: number;
	// URLごとに応答のstatusを変える。無ければstatusを使う。
	statusFor?: (url: string) => number | undefined;
	// 要求の要素から作る応答の本文。無ければ本文の無い応答とする。
	replyFor?: (items: Record<string, unknown>[]) => unknown;
	homeDir?: string;
	env?: Env;
	git?: RunGit;
	fetchError?: Error;
	// 応答を返さず、要求のsignalが中断したらその理由で失敗するfetch。
	hang?: boolean;
	// URLごとの、応答するまでのミリ秒。その前に要求のsignalが中断したら、その理由で失敗する。
	answerAfterMs?: (url: string) => number;
	// `harnessforce allow`の結果。無ければ`harnessforce`がPATHに無い場合とする。`found`で省いた欄は、
	// config snapshotと利用の要約を送り、尋ねたrepositoryをすべて許可する結果とする。
	userKey?: UserKeyAnswer | ((request: AllowRequest) => UserKeyAnswer);
	// `harnessforce login`が書いたテレメトリの設定があるか。既定はある。
	telemetryConfigured?: boolean;
	otelHeadersHelperRunnable?: boolean;
	// managed-settings.jsonのenv。既定のWorkspace用のkeyと送信先に重ね、undefinedの値は除く。nullならfileを置かない。
	managed?: Env | null;
	// 応答の`Harnessforce-Client-Update`（client-updates.md「応答のheader」）。
	updateHeader?: string;
	// Claude Codeがpluginを自動更新するとみなせるか。既定はみなせない。
	pluginAutoUpdate?: boolean;
	// pluginを版に固定した端末（client-collection-control.md「版の固定」）。
	pluginPinned?: boolean;
	// `harnessforce --version`の出力。既定は読めない（PATHに無い、失敗した）場合とする。
	cliVersion?: string;
	// このhookを起動したNode.jsの版。既定は修正済みの版。
	nodeVersion?: string;
	// HarnessforceのMCP serverが設定されているのに使えないか。既定は使える（または読めない）。
	mcpNotReady?: boolean;
	// 接続先を与えたbuildのpluginか（client-updates.md「版の申告」）。
	dev?: boolean;
	// `harnessforce allow --work-state`の結果。既定はCLIを起動できない場合とする。
	workDelivered?: WorkDelivered;
	// buildの、cloudのsessionの送信先（agent-coverage.md「cloudの動作」）。既定は無い。
	cloudIngest?: string;
	// `GET /v1/key-configuration`の応答。無ければ`metadata`。nullなら読めない（503）。
	keyConfiguration?: { preset: string; send_content: boolean } | null;
	// CLIを見つけられるか。既定は見つからない。
	hasCli?: boolean;
};

// testのpluginが必要とするCLIの版（client-updates.md「pluginが必要とするCLIの版」）。
const REQUIRED_CLI_VERSION = "0.7.0";

// testが使うpluginの版（client-updates.md「版の申告」）。
export const PLUGIN_VERSION = "0.2.0";

// managed settingsのfileが配るWorkspace用のkeyと送信先。
export const MANAGED_ENV = {
	HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
	HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_secret",
};

const withoutUndefined = (env: Env) =>
	Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined));

export function harness(options: HarnessOptions = {}) {
	const requests: { url: string; init: RequestInit }[] = [];
	const out: string[] = [];
	const err: string[] = [];
	let userKeyReads = 0;
	const allowRequests: AllowRequest[] = [];
	const unauthorizedReports: UnauthorizedReport[] = [];
	const noticeShownReports: UnauthorizedReport[] = [];
	const workDeliveries: WorkDelivery[] = [];
	const rulesBuilds: string[] = [];
	const sleeps: number[] = [];
	const cliInstalls: InstallRequest[] = [];
	// testの途中で読めるようになるcaseのため、書き換えられる。
	const keyConfiguration = {
		current:
			options.keyConfiguration === undefined
				? { preset: "metadata", send_content: false }
				: options.keyConfiguration,
	};
	// stdoutへの出力と、示した1行の記録の順。
	const order: ("stdout" | "noticeShown")[] = [];
	let cliVersionReads = 0;
	let mcpEnables = 0;
	const deps: HookDeps = {
		// processの環境変数。repositoryのsettingsが書けるため、Workspace用のkeyには使われない。
		env: { ...options.env },
		now: () => new Date("2026-09-26T00:00:00Z"),
		processStartMs: Date.parse("2026-09-26T00:00:00Z"),
		sleep: async (ms) => {
			sleeps.push(ms);
		},
		// 既定では存在しないdirectoryを指し、構成が0件（snapshotを送らない）になる。
		homeDir: options.homeDir ?? "/nonexistent/hf-home",
		managedDir: managedDir(
			options.managed === null
				? null
				: { env: withoutUndefined({ ...MANAGED_ENV, ...options.managed }) },
		),
		git: options.git ?? fakeGit(),
		organizationFile: undefined,
		startRulesBuild: async (cwd) => {
			rulesBuilds.push(cwd);
		},
		cloudIngest:
			options.cloudIngest === undefined
				? undefined
				: new URL(options.cloudIngest),
		fetch: async (url, init) => {
			requests.push({ url: url.href, init });
			if (options.fetchError) throw options.fetchError;
			if (url.pathname.endsWith("/v1/key-configuration") && !options.hang)
				return keyConfiguration.current
					? Response.json(keyConfiguration.current)
					: new Response(null, { status: 503 });
			if (options.hang)
				return new Promise((_, reject) =>
					init.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					),
				);
			const delayMs = options.answerAfterMs?.(url.href);
			if (delayMs)
				await new Promise<void>((resolve, reject) => {
					const answer = setTimeout(resolve, delayMs);
					init.signal?.addEventListener("abort", () => {
						clearTimeout(answer);
						reject(init.signal?.reason);
					});
				});
			const status = options.statusFor?.(url.href) ?? options.status ?? 200;
			const reply = options.replyFor?.(JSON.parse(String(init.body)));
			return new Response(reply === undefined ? null : JSON.stringify(reply), {
				status,
				headers: options.updateHeader
					? { "harnessforce-client-update": options.updateHeader }
					: {},
			});
		},
		client: {
			component: "claude-code-plugin",
			version: PLUGIN_VERSION,
			dev: options.dev ?? false,
		},
		requiredCliVersion: REQUIRED_CLI_VERSION,
		readCliVersion: async () => {
			cliVersionReads += 1;
			return options.cliVersion;
		},
		nodeVersion: options.nodeVersion ?? "26.15.1",
		hasCli: async () => options.hasCli ?? false,
		startCliInstall: async (request) => {
			cliInstalls.push(request);
		},
		isMcpNotReady: async () => options.mcpNotReady ?? false,
		isPluginAutoUpdateEffective: async () => options.pluginAutoUpdate ?? false,
		isPluginPinned: async () => options.pluginPinned ?? false,
		enableLegacyMcpPlugin: async () => {
			mcpEnables += 1;
		},
		stdout: (text) => {
			order.push("stdout");
			out.push(text);
		},
		stderr: (text) => err.push(text),
		isTelemetryConfigured: async () => options.telemetryConfigured ?? true,
		isOtelHeadersHelperRunnable: async () =>
			options.otelHeadersHelperRunnable ?? true,
		reportUnauthorized: async (report) => {
			unauthorizedReports.push(report);
		},
		reportNoticeShown: async (report) => {
			order.push("noticeShown");
			noticeShownReports.push(report);
		},
		deliverWork: async (delivery) => {
			workDeliveries.push(delivery);
			return options.workDelivered ?? "missing";
		},
		readAllowance: async (request) => {
			userKeyReads += 1;
			allowRequests.push(request);
			const answer =
				typeof options.userKey === "function"
					? options.userKey(request)
					: (options.userKey ?? { kind: "missing" });
			return answer.kind === "found"
				? {
						omitsConfigAndUsage: false,
						repositories: [...(request.repositories ?? [])],
						...answer,
					}
				: answer;
		},
	};
	return {
		deps,
		requests,
		userKeyReads: () => userKeyReads,
		allowRequests,
		unauthorizedReports,
		noticeShownReports,
		workDeliveries,
		rulesBuilds,
		sleeps,
		cliInstalls,
		keyConfiguration,
		order,
		cliVersionReads: () => cliVersionReads,
		mcpEnables: () => mcpEnables,
		bodies: () =>
			requests.map((r) => JSON.parse(String(r.init.body)) as unknown[]),
		bodiesTo: (path: string) =>
			requests
				.filter((r) => new URL(r.url).pathname.endsWith(path))
				.map((r) => JSON.parse(String(r.init.body)) as unknown[]),
		out: () => out.join(""),
		err: () => err.join(""),
	};
}

export type Harness = ReturnType<typeof harness>;

export const scratchpad = () => tempDir("hf-scratch-");
// hookへ環境変数CLAUDE_PLUGIN_DATAで渡されるpluginのdata directory。
export const pluginData = () => tempDir("hf-data-");

// correlation.md「session context」: SessionStartのstdoutへ出す唯一のJSONのobject。401ではsystemMessageを加える。
export const sessionContext = (
	extra: { systemMessage?: string } = {},
	sessionId = "s-1",
) => ({
	hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: `harnessforce agent_session_id: ${sessionId}\n\n${usingHarnessforceBody}`,
	},
	...extra,
});
export const sessionContextLine = (
	extra: { systemMessage?: string } = {},
	sessionId = "s-1",
) => `${JSON.stringify(sessionContext(extra, sessionId))}\n`;
