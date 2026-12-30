import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { readClaudeRateLimits } from "@harnessforce/agent-core/claude-rate-limits";
import {
	type ClientIdentity,
	cliBelowRequiredLine,
	noticeLine,
	pluginUpdateStep,
	readSavedUpdateState,
	readUpdateState,
	recheckClientStatus,
	recordingFetch,
	unsupportedLine,
	updateLine,
} from "@harnessforce/agent-core/client-update";
import {
	cloudIngestBaseFor,
	isClaudeCodeCloud,
	type KeyConfiguration,
	readKeyConfiguration,
} from "@harnessforce/agent-core/cloud";
import {
	COLLECT_BUDGET_MS,
	collectConfig,
} from "@harnessforce/agent-core/config/collect";
import type { ConfigComponent } from "@harnessforce/agent-core/config/component";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import {
	CLI_NOT_FOUND_WARNING,
	CLOUD_INGEST_TIMED_OUT_WARNING,
	CLOUD_INGEST_UNREACHABLE_WARNING,
	CLOUD_NETWORK_SECRET_MISSING_WARNING,
	CLOUD_URL_NOT_HARNESSFORCE_WARNING,
	DESTINATION_MISMATCH_WARNING,
	INVALID_ENDPOINT_WARNING,
	keyMissingWarning,
	keyUnreadableWarning,
	notConfiguredWarning,
	OTEL_HEADERS_HELPER_UNRUNNABLE_WARNING,
	REGISTRATION_FAILED_WARNING,
	REVOKED_KEY_MESSAGES,
	TELEMETRY_NOT_CONFIGURED_WARNING,
} from "@harnessforce/agent-core/hook-warning";
import {
	type Destination,
	type IngestItem,
	type IngestPath,
	ingestBaseFrom,
	postItems,
	type SendOutcome,
	workspaceIdOfDestination,
} from "@harnessforce/agent-core/ingest";
import { isIssueIdentifier } from "@harnessforce/agent-core/issue";
import { vulnerableNodeLine } from "@harnessforce/agent-core/node-security";
import { isObject } from "@harnessforce/agent-core/object";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import {
	readSessionRules,
	snapshotRules,
} from "@harnessforce/agent-core/repository-rules/snapshot";
import {
	isSelfCountGuardOff,
	mcpNotReadyLine,
	preToolUseDeny,
	selfCountDenial,
	selfCountReason,
} from "@harnessforce/agent-core/self-count-guard";
import {
	sessionContext,
	sessionContextLevelOf,
} from "@harnessforce/agent-core/session-context";
import {
	queueTurn,
	readClaudeTurn,
	sendPendingTurns,
} from "@harnessforce/agent-core/session-turn";
import {
	pendingToolCall,
	recordWaits,
} from "@harnessforce/agent-core/session-wait";
import { SESSION_END_TIMEOUT_ENV } from "@harnessforce/agent-core/telemetry-settings";
import {
	parseTranscript,
	transcriptSessionImport,
} from "@harnessforce/agent-core/transcript";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { readSendUsageLimits } from "@harnessforce/agent-core/usage-limits-choice";
import { resolveProjectRoot, resolveVcs } from "@harnessforce/agent-core/vcs";
import {
	claudeLocationStatePath,
	hasPendingWork,
	type LocationEvent,
	observedDirectories,
	recordObservedWork,
	recordSessionStart,
	sendAllWork,
} from "@harnessforce/agent-core/work-location";
import type {
	ConfigSnapshot,
	RepositoryRules,
	SendConfiguration,
	SessionRegistration,
} from "@harnessforce/semconv";
import { agentsWindowDataDir } from "./agents-window.js";
import {
	antigravityDataDir,
	antigravityIdentifiers,
	antigravityReply,
	eagerMcpToolName,
	injectedContext,
} from "./antigravity.js";
import {
	CLI_PACKAGE,
	claimInstall,
	claimInstallNotice,
	type InstallRequest,
	installResultFile,
	isInstallFailed,
} from "./cloud-cli.js";
import { readFixedKey } from "./fixed-key.js";
import { type HookInput, type NamedAgent, parseHookInput } from "./input.js";
import { scratchDirOf } from "./scratch-dir.js";
import {
	claimFirstPrompt,
	isFirstPromptSent,
	isKeyConfigurationUnread,
	isMarkedUnauthorized,
	loadRegistration,
	markKeyConfigurationUnread,
	markUnauthorized,
	type Scratchpad,
	saveRegistration,
} from "./scratchpad.js";
import { COUNTING_EVENTS, countedOf } from "./usage/count.js";
import { sendSessionUsage, sendUnsentUsage } from "./usage/send.js";
import {
	appendRecord,
	createState,
	type Identifiers,
	identifiersOf,
	type RecordLine,
	readRecord,
	readState,
	removeExpiredFiles,
	type UsageStore,
	usageStoreOf,
} from "./usage/store.js";
import type {
	AllowRead,
	AllowRequest,
	ContextChoice,
	UnauthorizedReport,
	WorkDelivered,
	WorkDelivery,
} from "./user-key.js";

export type HookDeps = {
	env: Env;
	now: () => Date;
	// hookのprocessが始まった時刻（ms）。SessionEndの送信の予算はここから数える。
	processStartMs: number;
	sleep: (ms: number) => Promise<void>;
	git: RunGit;
	// buildの接続先と同じ環境のingest。cloudのsessionはここへだけ送る（agent-coverage.md「cloudの動作」）。
	cloudIngest: URL | undefined;
	fetch: Fetch;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	homeDir: string;
	managedDir: string;
	// 組織が配る`/etc/harnessforce/managed.json`の場所。読まない端末ではundefined。
	organizationFile: string | undefined;
	// `harnessforce rules build`をhookの外のprocessとして起動し、終わりを待たない。
	startRulesBuild: (cwd: string) => Promise<void>;
	// `harnessforce allow`を起動して、送ってよいかの判定と、判定で決めたWorkspaceの利用者用IngestKeyを読む。
	readAllowance: (request: AllowRequest) => Promise<AllowRead>;
	// 利用者用のkeyの401をCLIへ渡す。CLIがそのWorkspaceの許可の写しを消し、以後のsessionを送らない。
	reportUnauthorized: (report: UnauthorizedReport) => Promise<void>;
	reportNoticeShown: (report: UnauthorizedReport) => Promise<void>;
	// 作業位置とcommitの記録のfileを`harnessforce allow --work-state`へ渡し、repositoryごとの判定のWorkspaceへ送らせる。
	deliverWork: (delivery: WorkDelivery) => Promise<WorkDelivered>;
	// `harnessforce login`が書いたClaude Codeのテレメトリの設定があるか（correlation.md「送信の健全性」）。
	isTelemetryConfigured: () => Promise<boolean>;
	// user settingsの`otelHeadersHelper`をClaude Codeが起動できるか（correlation.md「送信の健全性」）。
	// `harnessforce login`の書く形でなければtrueとする。
	isOtelHeadersHelperRunnable: (cwd: string) => Promise<boolean>;
	// このpluginの版。Harnessforceへの要求の`User-Agent`に載せる（client-updates.md「版の申告」）。
	client: ClientIdentity;
	// Claude Codeがpluginを自動更新するとみなせるか。sessionのcwdのrepositoryの設定も見る。
	isPluginAutoUpdateEffective: (cwd: string) => Promise<boolean>;
	// pluginを版に固定した端末か。更新の1行を`harnessforce login --plugin-version`にする。
	isPluginPinned: () => Promise<boolean>;
	// この仕様より前の端末で`harnessforce-mcp`も有効にする（client-collection-control.md「既存の端末の更新」）。
	enableLegacyMcpPlugin: () => Promise<unknown>;
	// pluginが起動するCLIのcommandとoptionをすべて持つ最も古いCLIの版（client-updates.md「pluginが必要とするCLIの版」）。
	requiredCliVersion: string;
	// `harnessforce --version`の出力。起動できない、上限時間を超えた、0以外で終わった場合はundefined。
	readCliVersion: (cwd: string) => Promise<string | undefined>;
	// agent-coverage.md「Claude Codeのcloud」: CLIを見つけられるかと、背後の導入の起動。
	hasCli: (cwd: string) => Promise<boolean>;
	startCliInstall: (request: InstallRequest) => Promise<void>;
	// このhookを起動したNode.jsの版。修正前の版なら、更新の案内の1行を示す。
	nodeVersion: string;
	// HarnessforceのMCP serverが設定されているのに、接続できないか認証が要るか。読めない、設定が無い、接続済みならfalse。
	isMcpNotReady: () => Promise<boolean>;
	// hookが引数で名乗ったagent。
	namedAgent?: NamedAgent;
};

// runHookが、要求に版を申告するfetchへ差し替えた依存。baseFetchは差し替える前のfetchとする。
type Deps = HookDeps & { baseFetch: Fetch };

// client-updates.md「状態の保存」: pluginの更新をまたいで残るdata directoryに置く。
const pluginStatePath = (env: Env) =>
	env.CLAUDE_PLUGIN_DATA && isAbsolute(env.CLAUDE_PLUGIN_DATA)
		? join(env.CLAUDE_PLUGIN_DATA, "update-status.json")
		: undefined;
// CLIが自身の状態を置くfile。`harnessforce allow`が終了コード5で終わったときに確かめ直す。
const cliStatePath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "update-status.json");
// directoryはpackageを取ってくるshellの形の文字列を指摘するため、commandを書かずにpackageの名前を示す。
const CLI_UPDATE_PROSE =
	"Update the npm package `@harnessforce/cli` to its latest version";
const CLI_UNSUPPORTED_WARNING = unsupportedLine("cli", CLI_UPDATE_PROSE);

// resumeとcompactは同じsessionの継続なので送らない。未知のsourceも送らない。
const REGISTERING_SOURCES = new Set(["startup", "clear", "fork"]);

const logError = (deps: Deps) => (error: unknown) =>
	deps.stderr(
		`harnessforce: ${error instanceof Error ? error.message : String(error)}\n`,
	);

type Subject =
	| "session registration"
	| "config snapshot"
	| "session usage"
	| "session import"
	| "session wait"
	| "session turn";
const report = (deps: Deps, subject: Subject, detail: string) =>
	deps.stderr(`harnessforce: ${subject} ${detail}\n`);

// keyを得られなかった理由ごとの警告（correlation.md「送信の健全性」）。
const KEY_WARNINGS: Partial<Record<AllowRead["kind"], string>> = {
	missing: CLI_NOT_FOUND_WARNING,
	absent: keyMissingWarning("claude_code"),
	withheld: DESTINATION_MISMATCH_WARNING.claude_code,
	unreadable: keyUnreadableWarning("claude_code"),
};

// 表示する1行と、その順位を決める種類（correlation.md「hookの警告」）。sendingは送信の設定と失敗の警告と、
// 許可していないrepositoryで送らない理由の1行。
type Notice = {
	kind: "revoked" | "clientUnsupported" | "sending";
	message: string;
	// この仕様より前の端末へ1回だけ示す選び直す手順。示したらCLIへ渡して記録させる。
	isLegacy?: boolean;
};

// 送れない理由が利用者の設定にあるとき、または許可していないsessionのときだけwarningを返す（correlation.md「hookの警告」）。
type Resolved = {
	destination?: Destination;
	warning?: Notice;
	// 利用者用のkeyで送る端末の選択: config snapshotと利用の要約を送らない。
	omitsConfigAndUsage?: boolean;
	// 利用者用のkeyで送る端末の、送ってよいrepository。
	allowedRepositories?: ReadonlySet<string>;
	// 利用者用のkeyで送る端末の、registrationに載せる送信の構成。
	sendConfiguration?: SendConfiguration;
	// 許可していないsession。
	isNotAllowed?: boolean;
	// 注入するcontextの量。CLIが返さなければundefinedで、`contextWithoutCli`で決める。
	context?: ContextChoice;
};

const withContext = (context: ContextChoice | undefined) =>
	context === undefined ? {} : { context };

const sendingNotice = (message: string | undefined): Notice | undefined =>
	message === undefined ? undefined : { kind: "sending", message };

const NOT_CONFIGURED: Resolved = {
	warning: { kind: "sending", message: notConfiguredWarning("claude_code") },
};

// 利用者用のkeyは、`harnessforce allow`がsessionを判定し、送信先の固定を確かめたうえで返す。
async function resolveUserDestination(
	deps: Deps,
	request: AllowRequest,
	ingestBase: URL | undefined,
): Promise<Resolved> {
	const read = await deps.readAllowance(request);
	// 送信が未設定: login済みのWorkspaceもWorkspace用のkeyも無い。送信先の不正より先に判定する。
	if (read.kind === "notLoggedIn") {
		report(deps, "session registration", "skipped (not configured)");
		return { ...NOT_CONFIGURED, ...withContext(read.context) };
	}
	if (!ingestBase) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return { warning: sendingNotice(INVALID_ENDPOINT_WARNING) };
	}
	if (read.kind === "found")
		return {
			destination: { ingestBase, key: read.key, keyKind: "user" },
			omitsConfigAndUsage: read.omitsConfigAndUsage,
			allowedRepositories: new Set(read.repositories),
			...(read.sendConfiguration === undefined
				? {}
				: { sendConfiguration: read.sendConfiguration }),
			// この仕様より前の端末へ1回だけ示す1行。送信の状態の通知として、許可していない理由と同じ順位で示す。
			...(read.notice === undefined
				? {}
				: {
						warning: {
							kind: "sending",
							message: read.notice,
							isLegacy: true,
						} satisfies Notice,
					}),
			...withContext(read.context),
		};
	// 許可していないsessionは、設定の不備ではない。送らない理由の1行だけを示す。
	if (read.kind === "notAllowed")
		return {
			warning: sendingNotice(read.message),
			isNotAllowed: true,
			...withContext(read.context),
		};
	if (read.kind !== "missing")
		deps.stderr("harnessforce: no user key in keychain or read failed\n");
	report(deps, "session registration", "skipped (no ingest key)");
	// clientの版が対応外の警告は、送信の設定の警告より先に示す（correlation.md「hookの警告」）。
	if (read.kind === "cliUnsupported") {
		await recheckCliStatus(deps, ingestBase);
		return {
			warning: { kind: "clientUnsupported", message: CLI_UNSUPPORTED_WARNING },
		};
	}
	return { warning: sendingNotice(KEY_WARNINGS[read.kind]) };
}

// agent-coverage.md「cloudの動作」、cli-collection.md「cloudでの構成」: registrationには、keyの構成をそのまま示す。
// 構成を読めなければ`metadata`として扱う。cloudのhookはOTLPを送らない。
function cloudSendConfiguration(
	configuration: KeyConfiguration | undefined,
): SendConfiguration {
	const content = configuration?.sendContent ?? false;
	return {
		otlp: { logs: false, traces: false, metrics: false },
		content: { prompts: content, model_and_tools: content },
		config_and_usage: configuration?.preset === "team",
	};
}

const NOT_HARNESSFORCE = "not-harnessforce";

/**
 * cloudのsessionの送信先。環境の`HARNESSFORCE_URL`があれば、それが指すHarnessforceの環境のingest（stagingを向けた環境の
 * sessionをstagingへ記録する）、無ければbuildの既定のingestとする。`HARNESSFORCE_URL`からは`*.harnessforce.dev`の
 * ingestしか導かず、`HARNESSFORCE_ENDPOINT`は読まない。repositoryの設定がsessionのmetadataをHarnessforceの外のhostへ
 * 出さないためである。Harnessforceの環境を指さない`HARNESSFORCE_URL`は、buildの既定へ黙って戻さず、送らない。
 */
function cloudIngestOf(deps: Deps): URL | typeof NOT_HARNESSFORCE | undefined {
	const url = deps.env.HARNESSFORCE_URL;
	if (!url) return deps.cloudIngest;
	return cloudIngestBaseFor(url) ?? NOT_HARNESSFORCE;
}

/**
 * cloudのsessionは、keyを読まず、`harnessforce allow`の判定を当てず、`cloudIngestOf`のingestへ`Authorization`無しで送る。
 * agent proxyが、そのhostに置いたnetwork secretを付ける。cloudの送信先を持たないbuildは、何も送らない。
 */
function cloudResolved(deps: Deps): Resolved {
	const ingest = cloudIngestOf(deps);
	if (ingest === NOT_HARNESSFORCE)
		return { warning: sendingNotice(CLOUD_URL_NOT_HARNESSFORCE_WARNING) };
	if (!ingest) return {};
	return {
		destination: { ingestBase: ingest, keyKind: "cloud" },
		context: { level: "full" },
	};
}

/**
 * cloudのsessionの開始だけ、keyの構成を読んで送る範囲を決める。`team`以外と読めない場合は、config snapshotと利用の要約を
 * 送らない。VMの起動直後は読めないことがあるため、印を残して最初のpromptでもう1度読む。
 */
async function withKeyConfiguration(
	resolved: Resolved,
	input: HookInput,
	deps: Deps,
): Promise<Resolved> {
	const { destination } = resolved;
	if (destination?.keyKind !== "cloud") return resolved;
	const configuration = await readKeyConfiguration(
		destination.ingestBase,
		deps.fetch,
	);
	if (!configuration && input.scratchpad)
		await markKeyConfigurationUnread(input.scratchpad).catch(logError(deps));
	return {
		...resolved,
		omitsConfigAndUsage: configuration?.preset !== "team",
		sendConfiguration: cloudSendConfiguration(configuration),
	};
}

// CLIを起動せず、hookが自分で送る端末: cloudのsessionと、固定のkeyの端末。
const sendsWithoutCli = async (deps: Deps) =>
	isClaudeCodeCloud(deps.env) ||
	(await readFixedKey(deps.managedDir, deps.env)) !== undefined;

/**
 * Workspace用のkeyとその送信先はmanaged settingsのfileからだけ読む。processの環境変数はrepositoryのsettingsが書けるためである。
 * 無ければpluginの設定のkeyを使う（readFixedKey）。これらの固定のkeyの端末には判定を当てない。固定のkeyが無ければ、processの
 * 環境変数の送信先と、`harnessforce allow`が判定で決めたWorkspaceの利用者用のkeyを使う。送信先が無ければ、CLIを起動せずに未設定とする。
 * withUserKeyが偽なら、固定のkeyが無いときは何も書かずに送らない。
 */
async function resolveDestination(
	deps: Deps,
	request: AllowRequest,
	withUserKey = true,
): Promise<Resolved> {
	if (isClaudeCodeCloud(deps.env)) return cloudResolved(deps);
	const fixed = await readFixedKey(deps.managedDir, deps.env);
	if (!fixed && !withUserKey) return {};
	const endpoint = fixed ? fixed.endpoint : deps.env.HARNESSFORCE_ENDPOINT;
	const ingestBase = ingestBaseFrom(endpoint);
	if (!endpoint) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return NOT_CONFIGURED;
	}
	if (!fixed) return resolveUserDestination(deps, request, ingestBase);
	if (!ingestBase) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return { warning: sendingNotice(INVALID_ENDPOINT_WARNING) };
	}
	return {
		destination: { ingestBase, key: fixed.key, keyKind: fixed.keyKind },
	};
}

// CLIの状態のfileを、そのCLIの版で確かめ直す。CLIのcommandを実行しない利用者でも、最小対応版の誤りを直した後に戻るためである。
async function recheckCliStatus(deps: Deps, ingestBase: URL): Promise<void> {
	const statePath = cliStatePath(deps.homeDir);
	// CLIの版はpluginに分からないため、状態のfileが持つ版をそのまま使う。
	const state = await readSavedUpdateState(statePath);
	if (!state) return;
	const cli: ClientIdentity = {
		component: "cli",
		version: state.version,
		dev: false,
	};
	await recheckClientStatus({
		state,
		ingestBase,
		fetch: recordingFetch(deps.baseFetch, cli, statePath, deps.now),
		statePath,
		version: state.version,
		now: deps.now,
	});
}

// Workspace用のkeyではsource=cliを名乗らない（control-plane.md「認証の種類と信頼」）。
function registrationSource(
	destination: Destination,
	env: Env,
): Pick<SessionRegistration, "source" | "issue_identifier"> {
	const issue = env.HARNESSFORCE_ISSUE;
	return destination.keyKind === "user" && issue && isIssueIdentifier(issue)
		? { source: "cli", issue_identifier: issue }
		: { source: "hook" };
}

async function send(
	destination: Destination,
	path: IngestPath,
	item: IngestItem,
	subject: Subject,
	deps: Deps,
	timeoutMs?: number,
): Promise<SendOutcome> {
	const outcome = await postItems(
		destination,
		path,
		[item],
		deps.fetch,
		timeoutMs,
	);
	if (outcome.kind === "failed")
		report(deps, subject, `failed (${outcome.reason})`);
	return outcome;
}

// 同じsessionで表示は1回まで。SessionStartで登録とsnapshotの両方が401でも1回だけ呼ぶ。
// exit 0のhookのstderrは利用者に届かないため、呼び出し側が返した文言をsystemMessageでも示す。
// Workspace用のkeyは許可の写しを使わないため、渡さない。
async function forgetRevokedUserKey(
	destination: Destination,
	input: Pick<HookInput, "cwd" | "sessionId">,
	deps: Deps,
): Promise<void> {
	if (destination.keyKind !== "user") return;
	await deps
		.reportUnauthorized({ cwd: input.cwd, sessionId: input.sessionId })
		.catch(logError(deps));
}

async function reportRevokedKey(
	destination: Destination,
	input: Pick<HookInput, "cwd" | "sessionId" | "scratchpad">,
	deps: Deps,
): Promise<string> {
	const message =
		destination.keyKind === "cloud"
			? CLOUD_NETWORK_SECRET_MISSING_WARNING
			: REVOKED_KEY_MESSAGES[destination.keyKind];
	deps.stderr(`${message}\n`);
	if (input.scratchpad)
		await markUnauthorized(input.scratchpad).catch(logError(deps));
	await forgetRevokedUserKey(destination, input, deps);
	return message;
}

const contextNoticeLines = (...lines: (string | undefined)[]) =>
	lines.filter((line) => line !== undefined).join("\n") || undefined;

// stdoutはJSONのobject1つだけとする（correlation.md「hook」）。JSONの出力はstdoutがそのobjectだけのときに解釈される。
const writeJson = (deps: Deps, output: object) =>
	deps.stdout(`${JSON.stringify(output)}\n`);

async function registerSession(
	input: HookInput,
	destination: Destination,
	deps: Deps,
	sendConfiguration: SendConfiguration | undefined,
): Promise<SendOutcome | undefined> {
	const vcs = await resolveVcs(input.cwd, deps.git);
	if (!vcs) return undefined;
	const registration: SessionRegistration = {
		agent: input.agent,
		agent_session_id: input.sessionId,
		...vcs,
		...registrationSource(destination, deps.env),
		started_at: deps.now().toISOString(),
		...(sendConfiguration === undefined
			? {}
			: { send_configuration: sendConfiguration }),
	};
	// 保存に失敗しても登録は送る。UserPromptSubmitはこの保存が無ければ送らない。
	if (input.scratchpad)
		await saveRegistration(input.scratchpad, registration).catch(
			logError(deps),
		);
	return send(
		destination,
		"v1/sessions",
		registration,
		"session registration",
		deps,
	);
}

// 打ち切った場合と失敗した場合はundefinedを返す。
async function collectComponents(
	input: HookInput,
	deps: Deps,
): Promise<ConfigComponent[] | undefined> {
	// 収集の開始はproject rootを求める前とする（correlation.md「構成の収集」）。
	const startedMs = deps.now().getTime();
	try {
		const projectRoot = await resolveProjectRoot(input.cwd, deps.git);
		const result = await collectConfig({
			projectRoot,
			homeDir: deps.homeDir,
			managedDir: deps.managedDir,
			env: deps.env,
			isExpired: () => deps.now().getTime() - startedMs > COLLECT_BUDGET_MS,
		});
		if (result.kind === "collected") return result.components;
		report(deps, "config snapshot", `skipped (${result.reason})`);
	} catch (error) {
		logError(deps)(error);
	}
	return undefined;
}

// catch-layers.md「規則を作る処理」: config snapshotを送る端末で、入力が変わっていれば規則を作り直す。
// 返すのは今ある規則で、作り直した規則は次のsessionで送る。読めなくても構成は送る。
async function prepareRules(
	input: HookInput,
	deps: Deps,
): Promise<RepositoryRules | undefined> {
	const repository = await readSessionRules({
		cwd: input.cwd,
		homeDir: deps.homeDir,
		organizationFile: deps.organizationFile,
		configDir: resolve(
			absoluteEnv(deps.env.CLAUDE_CONFIG_DIR) ?? join(deps.homeDir, ".claude"),
		),
		git: deps.git,
	}).catch(logError(deps));
	// cloudのVMはsessionの後に残らず、作り直した規則を送る次のsessionが無い。agentのtokenを使わせない。
	if (repository?.isStale && !isClaudeCodeCloud(deps.env))
		await deps.startRulesBuild(input.cwd).catch(logError(deps));
	return repository?.rules;
}

// gitのrepositoryの外でも送る。componentsが0件なら送らない。
async function sendConfigSnapshot(
	input: HookInput,
	components: ConfigComponent[],
	rules: RepositoryRules | undefined,
	destination: Destination,
	deps: Deps,
): Promise<SendOutcome | undefined> {
	if (components.length === 0) return undefined;
	const snapshot: ConfigSnapshot = {
		agent: "claude_code",
		agent_session_id: input.sessionId,
		components,
		...snapshotRules(rules, components),
	};
	return send(
		destination,
		"v1/config-snapshots",
		snapshot,
		"config snapshot",
		deps,
	);
}

// correlation.md「状態のfileの作成」: 送信先のWorkspaceのidと、sessionのconfig snapshotの識別子を持つ。
/**
 * 画面の無い実行（`claude -p`とAgent SDK）か。
 * entrypointは親のprocessの値が残るため、Claude Codeが実行ごとに上書きする`CLAUDE_CODE_SESSION_ATTENDED`を先に見る。
 */
const isHeadless = (env: Env) =>
	env.CLAUDE_CODE_SESSION_ATTENDED === "0" ||
	(env.CLAUDE_CODE_SESSION_ATTENDED !== "1" &&
		Boolean(env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk-")));

async function createUsageState(
	usage: UsageStore,
	agent: HookInput["agent"],
	destination: Destination,
	identifiers: Identifiers,
	env: Env,
): Promise<void> {
	const workspaceId = workspaceIdOfDestination(destination);
	if (workspaceId === undefined) return;
	await createState(usage, {
		...(agent === "claude_code" ? {} : { agent }),
		// Grok Buildは上限を知る手段を配線していないため、0回と言えない。
		...(agent === "claude_code" && !isHeadless(env)
			? { countsLimitHits: true }
			: {}),
		workspaceId,
		identifiers,
		sentLength: 0,
		allowed: true,
	});
}

// 状態のfileが無いsessionでは記録しない。
async function appendIfRecording(
	usage: UsageStore,
	line: RecordLine,
): Promise<void> {
	if (await readState(usage)) await appendRecord(usage, line);
}

const promptIdOf = (input: HookInput) =>
	input.promptId === undefined ? {} : { promptId: input.promptId };

// 利用の要約の名前に使う識別子。Antigravityは、構成の収集の代わりにMCP serverの名前を読む。
const identifiersFor = async (
	input: HookInput,
	collected: Promise<ConfigComponent[] | undefined>,
	deps: Deps,
): Promise<Identifiers> =>
	input.agent === "antigravity"
		? antigravityIdentifiers(deps.homeDir, input.cwd)
		: identifiersOf((await collected) ?? []);

// SessionStartの利用の要約: このsessionの状態のfileを作り、他のsessionの送れていない要約を送る。
// 401は登録とsnapshotの401と同じく扱うため、送信の結果を返す。それ以外の失敗は次のsessionの開始で送り直す。
async function startUsage(
	usage: UsageStore,
	input: HookInput,
	destination: Destination,
	collected: Promise<ConfigComponent[] | undefined>,
	deps: Deps,
): Promise<SendOutcome | undefined> {
	const [, unsent] = await Promise.all([
		identifiersFor(input, collected, deps)
			.then((identifiers) =>
				createUsageState(
					usage,
					input.agent,
					destination,
					identifiers,
					deps.env,
				),
			)
			.catch(logError(deps)),
		sendUnsentUsage(usage, destination, deps).catch(logError(deps)),
	]);
	if (unsent?.kind === "failed")
		report(deps, "session usage", `failed (${unsent.reason})`);
	return unsent ?? undefined;
}

// 送信の結果として利用者へ表示する1行と、注入するcontextの量。
type Started = { notice?: Notice; context?: ContextChoice };

async function sendSessionStart(
	input: HookInput,
	usage: UsageStore | undefined,
	deps: Deps,
): Promise<Started> {
	const registers =
		input.source === undefined || REGISTERING_SOURCES.has(input.source);
	if (!registers && !usage) return {};
	if (input.scratchpad && (await isMarkedUnauthorized(input.scratchpad)))
		return {};
	const destined = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: registers,
	});
	// 状態のfileがある再開は、構成を読み直さない。
	const resolved =
		registers || !usage || !(await readState(usage))
			? await withKeyConfiguration(destined, input, deps)
			: destined;
	if (resolved.destination?.keyKind === "cloud")
		await startCliInstallOnce(input, deps).catch(logError(deps));
	const notice = await sendResolved(input, usage, deps, registers, resolved);
	return {
		...(notice === undefined ? {} : { notice }),
		...(resolved.context === undefined ? {} : { context: resolved.context }),
	};
}

// 利用者へ表示する1行。401のkeyの文言を、送信の失敗と設定の警告より優先する。
async function sendResolved(
	input: HookInput,
	usage: UsageStore | undefined,
	deps: Deps,
	registers: boolean,
	resolved: Resolved,
): Promise<Notice | undefined> {
	const { destination, warning, omitsConfigAndUsage, sendConfiguration } =
		resolved;
	// 警告は登録を送るsourceだけに出す（correlation.md「hookの警告」）。
	if (!destination) return registers ? warning : undefined;
	// config snapshotと利用の要約を送らない端末では、状態のfileも作らない。
	const recordsUsage = omitsConfigAndUsage ? undefined : usage;
	const isClaude = input.agent === "claude_code";
	// agent-coverage.md「Grok Build」「Antigravity」: config snapshotは送らない。Grok Buildは、名前を数えるための識別子は集める。
	const sendsSnapshot = registers && !omitsConfigAndUsage && isClaude;
	// resumeとcompactはsnapshotを送らないが、状態のfileを作るなら識別子のために構成を集める。
	// AntigravityはClaude Codeの構成を読まない。
	const collects =
		sendsSnapshot ||
		(input.agent !== "antigravity" &&
			recordsUsage &&
			!(await readState(recordsUsage)));
	const collected = collects
		? collectComponents(input, deps)
		: Promise.resolve(undefined);
	// Workspace用のkeyを配る組織は、テレメトリの設定をhookが読めない経路で配りうるため判定しない。
	// Claude Codeのテレメトリの設定は、Grok BuildとAntigravityの送信に関わらない。
	const checksSettings =
		registers && destination.keyKind === "user" && isClaude;
	const isConfigured = checksSettings
		? deps.isTelemetryConfigured()
		: Promise.resolve(true);
	const isHelperRunnable = checksSettings
		? deps.isOtelHeadersHelperRunnable(input.cwd).catch(() => true)
		: Promise.resolve(true);
	const rules = sendsSnapshot
		? prepareRules(input, deps)
		: Promise.resolve(undefined);
	const [registration, snapshot, unsent, configured, helperRunnable] =
		await Promise.all([
			registers
				? registerSession(input, destination, deps, sendConfiguration).catch(
						logError(deps),
					)
				: undefined,
			sendsSnapshot
				? Promise.all([collected, rules])
						.then(([components, found]) =>
							components
								? sendConfigSnapshot(
										input,
										components,
										found,
										destination,
										deps,
									)
								: undefined,
						)
						.catch(logError(deps))
				: undefined,
			recordsUsage
				? startUsage(recordsUsage, input, destination, collected, deps)
				: undefined,
			isConfigured,
			isHelperRunnable,
		]);
	if (
		[registration, snapshot, unsent].some(
			(outcome) => outcome?.kind === "unauthorized",
		)
	)
		return {
			kind: "revoked",
			message: await reportRevokedKey(destination, input, deps),
		};
	if (!configured) return sendingNotice(TELEMETRY_NOT_CONFIGURED_WARNING);
	if (!helperRunnable)
		return sendingNotice(OTEL_HEADERS_HELPER_UNRUNNABLE_WARNING);
	if (registration?.kind === "failed")
		return sendingNotice(
			destination.keyKind !== "cloud"
				? REGISTRATION_FAILED_WARNING
				: registration.reason === "TimeoutError"
					? CLOUD_INGEST_TIMED_OUT_WARNING
					: CLOUD_INGEST_UNREACHABLE_WARNING,
		);
	// 送る端末への通知（この仕様より前の端末の、選び直す手順の1行）。
	return registers ? warning : undefined;
}

// 送信先の判定と同じく、固定のkeyがあればその送信先、無ければprocessの環境変数の送信先へ確かめる。
async function statusCheckBase(deps: Deps): Promise<URL | undefined> {
	if (isClaudeCodeCloud(deps.env)) {
		const ingest = cloudIngestOf(deps);
		return ingest === NOT_HARNESSFORCE ? undefined : ingest;
	}
	const fixed = await readFixedKey(deps.managedDir, deps.env);
	return ingestBaseFrom(
		fixed ? fixed.endpoint : deps.env.HARNESSFORCE_ENDPOINT,
	);
}

/**
 * pluginの状態のfileがunsupportedなら送信を止める（client-updates.md「送信の停止」）。recheckなら、受けてから24時間以上
 * 経った状態を資格情報を送らずに確かめ直す。SessionEndは1秒の予算に収めるため確かめ直さない。
 */
async function isPluginBlocked(deps: Deps, recheck: boolean): Promise<boolean> {
	const statePath = pluginStatePath(deps.env);
	if (!statePath) return false;
	const state = await readUpdateState(statePath, deps.client.version);
	if (state?.status !== "unsupported") return false;
	const ingestBase = recheck ? await statusCheckBase(deps) : undefined;
	const checked = ingestBase
		? await recheckClientStatus({
				state,
				ingestBase,
				fetch: deps.fetch,
				statePath,
				version: deps.client.version,
				now: deps.now,
			})
		: state;
	return checked?.status === "unsupported";
}

/**
 * client-updates.md「pluginが必要とするCLIの版」: 導入済みのCLIが古ければその1行。接続先を与えたbuildは、同じbuildの
 * CLIと組で使うため判定しない。NO_UPDATE_NOTIFIERとCIでは抑止しない。新しい版の案内ではないためである。
 */
async function cliVersionLine(
	input: HookInput,
	deps: Deps,
): Promise<string | undefined> {
	// cloudのsessionのCLIはpluginが版を指定して入れるため、古い版を知らせない。
	if (deps.client.dev || isClaudeCodeCloud(deps.env)) return undefined;
	const output = await deps.readCliVersion(input.cwd);
	return output === undefined
		? undefined
		: cliBelowRequiredLine(output, deps.requiredCliVersion, CLI_UPDATE_PROSE);
}

// correlation.md「hookの警告」の順: 401、clientの版が対応外、送信の設定と失敗の警告、CLIがpluginの必要とする版より古い、
// Node.jsが修正前の版、clientの更新の期限、新しい版がある。
async function withUpdateLine(
	notice: Notice | undefined,
	cliLine: Promise<string | undefined>,
	input: HookInput,
	deps: Deps,
): Promise<string | undefined> {
	if (notice && notice.kind !== "sending") return notice.message;
	const statePath = pluginStatePath(deps.env);
	const state = statePath
		? await readUpdateState(statePath, deps.client.version)
		: undefined;
	const isPinned = () => deps.isPluginPinned().catch(() => false);
	if (state?.status === "unsupported")
		return updateLine(
			"claude-code-plugin",
			state,
			pluginUpdateStep(state.latest, await isPinned()),
		);
	if (notice) return notice.message;
	const cliTooOld = await cliLine;
	if (cliTooOld) return cliTooOld;
	const nodeLine = vulnerableNodeLine(deps.nodeVersion);
	if (nodeLine || !state || !statePath) return nodeLine;
	// Claude Codeが次のsessionまでに更新する間は、新しい版を示さない。
	return noticeLine("claude-code-plugin", statePath, state, {
		now: deps.now(),
		env: deps.env,
		isSuppressed: () => deps.isPluginAutoUpdateEffective(input.cwd),
		step: pluginUpdateStep(
			state.latest,
			state.status === "current" ? false : await isPinned(),
		),
	});
}

/**
 * CLIの答えが無い経路（送信先が無い、keyを読めない、401の印、対応外の版、開始の記録が無いresumeとcompact）の量。
 * 利用者が選んだ`none`や`minimal`を全文で上書きせず、Codexのhookと同じく`config.json`を読む。固定のkeyの端末は
 * 判定の対象外で、全文とする。読めない`config.json`は、鍵が無い端末と同じく全文と読む。
 */
async function contextWithoutCli(deps: Deps): Promise<ContextChoice> {
	if (await readFixedKey(deps.managedDir, deps.env)) return { level: "full" };
	const text = await readFile(
		join(deps.homeDir, ".harnessforce", "config.json"),
		"utf8",
	).catch(() => undefined);
	let value: unknown;
	try {
		value = text === undefined ? undefined : JSON.parse(text);
	} catch {
		value = undefined;
	}
	if (!isObject(value)) return { level: "full" };
	// client-collection-control.md「config directoryごとの設定」: このsessionの`CLAUDE_CONFIG_DIR`のscopeが量を狭める。CLIと同じく
	// 狭めるだけで、広げない。
	const configDir = resolve(
		absoluteEnv(deps.env.CLAUDE_CONFIG_DIR) ?? join(deps.homeDir, ".claude"),
	);
	const scope = isObject(value.scopes) ? value.scopes[configDir] : undefined;
	const levels = [
		value.session_context,
		...(isObject(scope) && "session_context" in scope
			? [scope.session_context]
			: []),
	].map((level) => CONTEXT_ORDER.indexOf(sessionContextLevelOf(level)));
	return { level: CONTEXT_ORDER[Math.min(...levels)] ?? "full" };
}

const CONTEXT_ORDER = ["none", "minimal", "full"] as const;

// sourceや送信の結果によらず、session contextを必ず1回出す。resumeとcompactの後のcontextにもsession IDを残すためである。
async function onSessionStart(input: HookInput, deps: Deps): Promise<void> {
	// Grok BuildのTerminal UIは`SessionStart`の出力を使わず、Claude Codeの設定とCLIの案内も当てはまらない。
	const isClaude = input.agent === "claude_code";
	// 接続の確認は、他の処理と並行して始める。
	const mcpNotReady = isClaude
		? deps.isMcpNotReady().catch(() => false)
		: Promise.resolve(false);
	const usage = usageStoreOf(input.sessionId, deps.env);
	const startedAt = deps.now();
	if (usage) await removeExpiredFiles(usage, startedAt).catch(logError(deps));
	// 最初に観測したworking treeのreflogを、sessionの開始から読む（session-scope.md「commit」）。再開では変えない。
	const locationStatePath = locationStatePathOf(input);
	if (locationStatePath)
		await recordSessionStart(locationStatePath, startedAt).catch(
			logError(deps),
		);
	const registers =
		input.source === undefined || REGISTERING_SOURCES.has(input.source);
	// `harnessforce allow`を起動するかによらず、登録を送るsourceで並行して起動する。
	const cliLine =
		registers && isClaude
			? cliVersionLine(input, deps).catch(() => undefined)
			: Promise.resolve(undefined);
	// 登録を送るsourceで行う。loginの再実行を待たずに、分かれたMCP serverを次のsessionから使えるようにする。
	if (registers && isClaude)
		await deps.enableLegacyMcpPlugin().catch(logError(deps));
	const blocked = await isPluginBlocked(deps, true).catch(() => false);
	const started: Started = blocked
		? {}
		: await sendSessionStart(input, usage, deps).catch((error) => {
				logError(deps)(error);
				return {};
			});
	const sent = started.notice;
	// 表示は登録を送るsourceだけとする（correlation.md「hookの警告」）。
	const message = registers
		? await withUpdateLine(sent, cliLine, input, deps).catch(
				() => sent?.message,
			)
		: sent?.message;
	if (usage)
		await appendIfRecording(usage, {
			at: startedAt.toISOString(),
			kind: "start",
			...promptIdOf(input),
		}).catch(logError(deps));
	const context =
		started.context ??
		(await contextWithoutCli(deps).catch(
			(): ContextChoice => ({ level: "full" }),
		));
	writeJson(deps, {
		...sessionContext(
			input.sessionId,
			context.level,
			context.statusLine,
			contextNoticeLines(
				(await mcpNotReady) ? mcpNotReadyLine("claude_code") : undefined,
				// cloudのsessionの画面は`systemMessage`を示さず、Antigravityは持たない。送れなかったことを、agentが利用者へ伝えられるようにする。
				isClaudeCodeCloud(deps.env) || input.agent === "antigravity"
					? message
					: undefined,
			),
		),
		...(message === undefined ? {} : { systemMessage: message }),
	});
	// 選び直す手順は、出力した後で、実際に示した場合だけCLIへ記録させる。より優先する1行に譲った回は、次のsessionで示す。
	if (isClaude && sent?.isLegacy && message === sent.message)
		await deps
			.reportNoticeShown({ cwd: input.cwd, sessionId: input.sessionId })
			.catch(logError(deps));
}

// 導入を待たない。CLIがあれば何もしない（setup scriptで入れた環境はcacheに残る）。
async function startCliInstallOnce(
	input: HookInput,
	deps: Deps,
): Promise<void> {
	const pad = input.scratchpad;
	// 接続先を与えたbuildは、同じbuildのCLIと組で使うため、公開の版を入れない。
	if (!pad || deps.client.dev || (await deps.hasCli(input.cwd))) return;
	if (!(await claimInstall(pad, deps.now()))) return;
	await deps.startCliInstall({
		cwd: input.cwd,
		version: deps.requiredCliVersion,
		resultFile: installResultFile(pad),
	});
}

// 導入に失敗したことを最初に知ったhookが示す1行。directoryの指摘を避けるため、commandの形で書かない。
async function cliInstallFailureLine(
	input: HookInput,
	deps: Deps,
): Promise<string | undefined> {
	const pad = input.scratchpad;
	if (!pad || !isClaudeCodeCloud(deps.env)) return undefined;
	if (!(await isInstallFailed(pad, deps.now()))) return undefined;
	if (await deps.hasCli(input.cwd)) return undefined;
	if (!(await claimInstallNotice(pad))) return undefined;
	return `Harnessforce could not install its CLI in this cloud session. To add it, install the npm package \`${CLI_PACKAGE}\` (version ${deps.requiredCliVersion} or later) globally in the setup script of this cloud environment`;
}

/**
 * VMの起動直後にkeyの構成を読めなかったsessionは、最初のpromptでもう1度読み、`team`ならconfig snapshotと利用の要約を送る。
 * 返すのは、代わりの登録に載せる送信の構成。
 */
async function retryKeyConfiguration(
	input: HookInput,
	destination: Destination,
	deps: Deps,
): Promise<SendConfiguration | undefined> {
	const pad = input.scratchpad;
	if (!pad || !(await isKeyConfigurationUnread(pad))) return undefined;
	if (destination.keyKind !== "cloud") return undefined;
	const configuration = await readKeyConfiguration(
		destination.ingestBase,
		deps.fetch,
	);
	if (!configuration) return undefined;
	if (configuration.preset === "team") {
		const components = await collectComponents(input, deps);
		const usage = usageStoreOf(input.sessionId, deps.env);
		if (usage)
			await createUsageState(
				usage,
				input.agent,
				destination,
				identifiersOf(components ?? []),
				deps.env,
			).catch(logError(deps));
		if (components)
			await sendConfigSnapshot(input, components, undefined, destination, deps);
	}
	return cloudSendConfiguration(configuration);
}

// sessionの最初のpromptだけ、SessionStartが保存した登録にprompt_idを加えて送る。SessionStartの送信の再送を兼ねる。
async function onUserPromptSubmit(input: HookInput, deps: Deps): Promise<void> {
	const installLine = await cliInstallFailureLine(input, deps).catch(
		logError(deps),
	);
	const revoked = await sendFirstPrompt(input, deps).catch(logError(deps));
	const lines = contextNoticeLines(
		revoked || undefined,
		installLine || undefined,
	);
	if (lines === undefined) return;
	writeJson(deps, {
		systemMessage: lines,
		// cloudのsessionの画面は`systemMessage`を示さないことがあるため、agentにも伝える。
		...(installLine
			? {
					hookSpecificOutput: {
						hookEventName: "UserPromptSubmit",
						additionalContext: installLine,
					},
				}
			: {}),
	});
}

// 401を受けた場合は、利用者へ示す1行を返す。
async function sendFirstPrompt(
	input: HookInput,
	deps: Deps,
): Promise<string | undefined> {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (usage)
		await appendIfRecording(usage, {
			at: deps.now().toISOString(),
			kind: "prompt",
			...promptIdOf(input),
		}).catch(logError(deps));
	const pad = input.scratchpad;
	if (!input.promptId || !pad) return;
	return resendRegistration(
		input,
		pad,
		{ first_prompt_id: input.promptId },
		deps,
	);
}

// SessionStartが保存した登録を、sessionで1回だけ送り直す。401を受けた場合は、利用者へ示す1行を返す。
async function resendRegistration(
	input: HookInput,
	pad: Scratchpad,
	added: Partial<SessionRegistration>,
	deps: Deps,
): Promise<string | undefined> {
	if (await isMarkedUnauthorized(pad)) return;
	if (await isPluginBlocked(deps, false)) return;
	const saved = await loadRegistration(pad);
	if (!saved || (await isFirstPromptSent(pad))) return;
	// 開始時の判定の記録があればそれに従う。SessionStartのhookが記録より前に終わったsessionだけ、このhookの`cwd`で
	// SessionStartと同じに判定して記録する（correlation.md「hook」: 代わりの登録のkeyの選び方はSessionStartと同じ）。
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: true,
	});
	if (!destination || !(await claimFirstPrompt(pad))) return;
	const retried = await retryKeyConfiguration(input, destination, deps).catch(
		logError(deps),
	);
	const outcome = await send(
		destination,
		"v1/sessions",
		{
			...saved,
			...(retried ? { send_configuration: retried } : {}),
			...added,
		},
		"session registration",
		deps,
	);
	if (outcome.kind === "unauthorized")
		return reportRevokedKey(destination, input, deps);
	return undefined;
}

/**
 * correlation.md「agentの待ち」: hookのeventで終わる待ちと始まる待ちを送る。送れなくても再送しない。本文を含まないため、
 * 本文と構成を送らない端末でも送る。deadlineMsがあれば、その時刻までに送り終える。stdoutへ何も書かない。
 */
async function sendSessionWaits(
	event: unknown,
	input: HookInput,
	deps: Deps,
	deadlineMs?: number,
): Promise<void> {
	const store = usageStoreOf(input.sessionId, deps.env);
	if (!store) return;
	const transcript = input.fields.transcript_path;
	const asked =
		event === "Notification" && typeof transcript === "string"
			? await pendingToolCall(transcript)
			: undefined;
	const waits = await recordWaits(event, {
		agent: "claude_code",
		sessionId: input.sessionId,
		toolName: asked?.toolName,
		// 利用の記録と同じdirectoryに置き、残った印を同じ保持期間で消す。
		markOf: (kind) => join(store.dir, `${input.sessionId}.wait-${kind}`),
		now: asked?.askedAt ?? deps.now(),
	});
	if (waits.length === 0) return;
	if (input.scratchpad && (await isMarkedUnauthorized(input.scratchpad)))
		return;
	if (await isPluginBlocked(deps, false)) return;
	// 送信先が無い理由は、SessionStartのhookが警告する。
	const { destination } = await resolveDestination(
		{ ...deps, stderr: () => {} },
		{ cwd: input.cwd, sessionId: input.sessionId, starts: false },
	);
	if (!destination) return;
	const remainingMs =
		deadlineMs === undefined
			? undefined
			: Math.ceil(deadlineMs - deps.now().getTime());
	if (remainingMs !== undefined && remainingMs <= 0) return;
	const outcome = await postItems(
		destination,
		"v1/sessions/waits",
		waits,
		deps.fetch,
		remainingMs,
	);
	if (outcome.kind === "failed")
		report(deps, "session wait", `failed (${outcome.reason})`);
	if (outcome.kind === "unauthorized")
		await reportRevokedKey(destination, input, deps);
}

const onWaitEvent = (input: HookInput, deps: Deps) =>
	sendSessionWaits(input.fields.hook_event_name, input, deps);

// correlation.md「送る契機」: SessionEndのhook全体の1.5秒の予算のうち、processの開始から使う時間。残りは余裕とする。
const SESSION_END_BUDGET_MS = 1000;

// Claude Codeは終了時のテレメトリの送信を約2秒で打ち切り、`CLAUDE_CODE_OTEL_SHUTDOWN_TIMEOUT_MS`を大きくしても延びないが、
// SessionEndのhookが動く間は送信が続く。短い`claude -p`は終了の間際に`otelHeadersHelper`の起動と全ての送信を行い、
// 3種類の送信はClaude Codeが1つずつ順に行うため、このprocessの開始からこの時間まで終わらずに待つ。
// helperが2.3秒、1回の送信が1.5秒でも届き、終了の延びが約3.6秒となる長さである。送り終えたかはhookから分からない。
const HEADLESS_EXIT_HOLD_MS = 4800;
// SessionEndの予算を超えるとhookが打ち切られるため、残りを起動の余裕とする。
const SESSION_END_DEFAULT_TIMEOUT_MS = 1500;
const HOLD_MARGIN_MS = 300;

async function holdExitForTelemetry(
	input: HookInput,
	deps: Deps,
): Promise<void> {
	// `/clear`と`/resume`のSessionEndの後はprocessが続き、送信も続くため、待たせない。
	const { reason } = input.fields;
	if (reason === "clear" || reason === "resume") return;
	if (!isHeadless(deps.env) || !(await deps.isTelemetryConfigured())) return;
	const budgetMs =
		Number(deps.env[SESSION_END_TIMEOUT_ENV]) || SESSION_END_DEFAULT_TIMEOUT_MS;
	const holdMs = Math.min(HEADLESS_EXIT_HOLD_MS, budgetMs - HOLD_MARGIN_MS);
	const remainingMs = deps.processStartMs + holdMs - deps.now().getTime();
	if (remainingMs > 0) await deps.sleep(remainingMs);
}

// 利用の要約は`harnessforce allow`を起動せず、固定のkey（Workspace用のkeyかpluginの設定のkey）を選ぶ場合だけ送る。JSONの出力は捨てられるためstdoutへ書かない。
async function onSessionEnd(input: HookInput, deps: Deps): Promise<void> {
	await Promise.all([
		sendSessionWaits(
			"SessionEnd",
			input,
			deps,
			deps.processStartMs + SESSION_END_BUDGET_MS,
		).catch(logError(deps)),
		sendUsageAtEnd(input, deps),
		holdExitForTelemetry(input, deps).catch(logError(deps)),
	]);
}

async function sendUsageAtEnd(input: HookInput, deps: Deps): Promise<void> {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (!usage) return;
	if (input.scratchpad && (await isMarkedUnauthorized(input.scratchpad)))
		return;
	if (await isPluginBlocked(deps, false)) return;
	const { destination } = await resolveDestination(
		deps,
		{ cwd: input.cwd, sessionId: input.sessionId, starts: false },
		false,
	);
	if (!destination) return;
	const outcome = await sendSessionUsage(
		usage,
		destination,
		deps.processStartMs + SESSION_END_BUDGET_MS,
		deps,
	);
	if (outcome && outcome.kind !== "accepted")
		report(
			deps,
			"session usage",
			`failed (${outcome.kind === "failed" ? outcome.reason : "HTTP 401"})`,
		);
}

// correlation.md「数えるhook」: 状態のfileの識別子で名前を対応させ、1回を1行として記録する。stdoutへ何も書かない。
const onCountingEvent =
	(event: (typeof COUNTING_EVENTS)[number]) =>
	async (input: HookInput, deps: Deps): Promise<void> => {
		const usage = usageStoreOf(input.sessionId, deps.env);
		const state = usage && (await readState(usage));
		const counted = state && countedOf(event, input.fields, state.identifiers);
		if (usage && counted)
			await appendRecord(usage, {
				at: deps.now().toISOString(),
				...promptIdOf(input),
				...counted,
			});
	};

// agent-coverage.md「Antigravity」: promptの送信のhookが無いため、登録の再送はmodelの呼び出しの前に行う。
async function onPreInvocation(input: HookInput, deps: Deps): Promise<void> {
	const pad = input.scratchpad;
	if (input.fields.is_subagent || !pad) return;
	const revoked = await resendRegistration(input, pad, {}, deps);
	if (revoked !== undefined) writeJson(deps, { systemMessage: revoked });
}

// Antigravityは失敗もPostToolUseで伝える。eagerなMCPのtool名は設定のserver名で分け、subagentは1つずつ数える。
async function onAntigravityToolUse(
	input: HookInput,
	deps: Deps,
): Promise<void> {
	const usage = usageStoreOf(input.sessionId, deps.env);
	const state = usage && (await readState(usage));
	if (!state) return;
	const count = onCountingEvent(
		input.fields.is_failed ? "post-tool-use-failure" : "post-tool-use",
	);
	const types = input.fields.subagent_types;
	const calls = Array.isArray(types)
		? types.map((type) => ({
				tool_name: "Agent",
				tool_input: { subagent_type: type },
			}))
		: [
				{
					tool_name: eagerMcpToolName(
						input.fields.tool_name,
						state.identifiers,
					),
				},
			];
	for (const call of calls)
		await count({ ...input, fields: { ...input.fields, ...call } }, deps);
}

const locationStatePathOf = (input: HookInput) =>
	input.scratchpad
		? claudeLocationStatePath(input.scratchpad.dir, input.sessionId)
		: undefined;

/**
 * correlation.md「sessionの作業位置」、session-scope.md「commit」: 観測した時点のworking treeのrepositoryとbranchと、そのworking tree
 * でsessionが作ったcommitを記録する。`Stop`は、観測したすべてのworking treeのcommitも読み、送っていないものがあれば送る。
 * 固定のkeyの端末は判定を当てずにそのWorkspaceへ送り、利用者用のkeyの端末はCLIにrepositoryごとのWorkspaceへ送らせる。
 * stdoutへ何も書かず、`CwdChanged`ではstderrにも書かない。
 */
/**
 * agent-coverage.md「Claude Codeのcloud」: 一覧のSessionは登録からは作られず、OTLPかsession importの要素から作られる。
 * cloudのsessionはOTLPを送れないため、turnの終わりごとに会話の記録からtokenとmodelを読み、sessionの始めからの累積として
 * session importの要素を送る。serverは同じsessionの後から受けた要素を正とする。repositoryとbranchはSessionStartの登録と
 * 同じ値とし、登録が無いsessionと、別のsessionの記録は送らない。
 */
async function sendCloudSessionImport(
	input: HookInput,
	deps: Deps,
): Promise<void> {
	const pad = input.scratchpad;
	const transcriptPath = input.fields.transcript_path;
	if (!pad || typeof transcriptPath !== "string" || !isAbsolute(transcriptPath))
		return;
	if (await isMarkedUnauthorized(pad)) return;
	const registration = await loadRegistration(pad);
	if (!registration?.repository) return;
	const { destination } = cloudResolved(deps);
	if (!destination) return;
	const parsed = await parseTranscript(transcriptPath);
	if (parsed.kind !== "session" || parsed.session.sessionId !== input.sessionId)
		return;
	await send(
		destination,
		"v1/imports/sessions",
		transcriptSessionImport(
			parsed.session,
			"cloud",
			registration.repository,
			registration.branch ?? parsed.session.branch,
		),
		"session import",
		deps,
		// このimportは一覧のtokenと費用の元で、既定の上限では間に合わないことがある。
		STOP_USAGE_BUDGET_MS,
	);
}

// correlation.md「送る契機」のStop: 1回の送信を待つ上限。
const STOP_USAGE_BUDGET_MS = 5000;

// agent-coverage.md「Grok Build」「Antigravity」「Claude Codeのcloud」: `SessionEnd`に送信を頼らず（cloudはVMの停止で
// 発火する記載が無い）、利用の要約を`Stop`ごとに累積で送る。
async function sendUsageAtStop(input: HookInput, deps: Deps): Promise<void> {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (!usage) return;
	if (input.scratchpad && (await isMarkedUnauthorized(input.scratchpad)))
		return;
	// 送るものが無いturnでは、`harnessforce allow`を起動しない。
	const state = await readState(usage);
	const record = state && (await readRecord(usage));
	if (!state || !record || record.length <= state.sentLength) return;
	if (await isPluginBlocked(deps, false)) return;
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false,
	});
	if (!destination) return;
	const outcome = await sendSessionUsage(
		usage,
		destination,
		deps.now().getTime() + STOP_USAGE_BUDGET_MS,
		deps,
	);
	if (outcome && outcome.kind !== "accepted")
		report(
			deps,
			"session usage",
			`failed (${outcome.kind === "failed" ? outcome.reason : "HTTP 401"})`,
		);
}

const onLocationEvent =
	(event: LocationEvent) =>
	async (input: HookInput, deps: Deps): Promise<void> => {
		const statePath = locationStatePathOf(input);
		if (!statePath) return;
		// Grok BuildとAntigravityの入力はClaude Codeの形に写してあり、観測の規則も同じである。
		// 失敗したtoolは観測しない（Claude CodeのPostToolUseFailureと同じ）。
		if (event === "post-tool-use" && input.fields.is_failed) return;
		const directories = observedDirectories(
			"claude_code",
			event,
			input.fields,
			input.cwd,
		);
		const state = await recordObservedWork(statePath, directories, deps, {
			includeAllTrees: event === "stop",
		});
		if (event === "stop" && isClaudeCodeCloud(deps.env))
			await sendCloudSessionImport(input, deps).catch(logError(deps));
		if (
			event === "stop" &&
			(input.agent !== "claude_code" || isClaudeCodeCloud(deps.env))
		)
			await sendUsageAtStop(input, deps).catch(logError(deps));
		if (event !== "stop" || !input.scratchpad) return;
		// 送るものが無いturnでは、`harnessforce allow`を起動しない。
		if (!hasPendingWork(state)) return;
		if (await isPluginBlocked(deps, false)) return;
		if (await sendsWithoutCli(deps)) {
			const workspace = await resolveDestination(
				deps,
				{ cwd: input.cwd, sessionId: input.sessionId, starts: false },
				false,
			);
			// cloudの送信先を持たないbuildと、固定のkeyの送信先が壊れた端末は送らない。利用者用のkeyで、意図しないWorkspaceへ送らないためである。
			if (!workspace.destination) return;
			if (await isMarkedUnauthorized(input.scratchpad)) return;
			const sent = await sendAllWork(
				statePath,
				state,
				{ agent: input.agent, sessionId: input.sessionId },
				workspace.destination,
				deps.fetch,
			);
			if (sent.kind !== "sent" || sent.outcome.kind === "accepted") return;
			if (sent.outcome.kind === "unauthorized") {
				await markUnauthorized(input.scratchpad).catch(logError(deps));
				deps.stderr("harnessforce: session location failed (unauthorized)\n");
				return;
			}
			deps.stderr(
				`harnessforce: session location failed (${sent.outcome.reason})\n`,
			);
			return;
		}
		const delivered = await deps.deliverWork({
			cwd: input.cwd,
			sessionId: input.sessionId,
			statePath,
		});
		if (delivered === "unauthorized") {
			// 帰属先のWorkspaceの401。CLIがそのWorkspaceの許可の写しを消し、以後そのrepositoryは保留になる。利用の要約もその
			// Workspaceへ送れないため、sessionに印を付ける。他のWorkspaceへの作業位置の送信は続ける。
			await markUnauthorized(input.scratchpad).catch(logError(deps));
			deps.stderr("harnessforce: session location failed (unauthorized)\n");
			return;
		}
		if (delivered === "sent" || delivered === "unchanged") return;
		// `--work-state`を持たない古いCLIは、引数を拒んで読める答えを返さない。記録はfileに残り、CLIを上げた後の`Stop`が送る。
		const cliLine =
			delivered === "unreadable"
				? await cliVersionLine(input, deps)
				: undefined;
		deps.stderr(
			`harnessforce: session location failed (${delivered})${cliLine ? `. ${cliLine}` : ""}\n`,
		);
	};

/**
 * catch-layers.md「Context、圧縮、添付」: turnの終わりごとに、contextの量、圧縮、添付の数を送る。数だけで本文を持たないため、
 * 本文やconfig snapshotと利用の要約を送らない端末も送る。送れなかったturnは、次の`Stop`が合わせて送る。
 */
async function sendTurn(input: HookInput, deps: Deps): Promise<void> {
	const { scratchpad: pad, promptId } = input;
	const transcriptPath = input.fields.transcript_path;
	if (
		!promptId ||
		typeof transcriptPath !== "string" ||
		!isAbsolute(transcriptPath)
	)
		return;
	if (pad && (await isMarkedUnauthorized(pad))) return;
	if (await isPluginBlocked(deps, false)) return;
	const contextWindow = input.fields.context_window;
	const size = isObject(contextWindow)
		? contextWindow.context_window_size
		: undefined;
	const windowTokens =
		typeof size === "number" && Number.isSafeInteger(size) && size >= 0
			? size
			: undefined;
	const source = {
		sessionId: input.sessionId,
		turnId: promptId,
		endedAt: deps.now().toISOString(),
	};
	const finalText = input.fields.last_assistant_message;
	const isSendingUsageLimits = await readSendUsageLimits(deps.homeDir);
	// 送らない間のturnは列にも消費率を積まない。後で送ると選び直しても出ないためである。
	const usageLimits = isSendingUsageLimits
		? await readClaudeRateLimits(deps.homeDir, input.sessionId, deps.now())
		: [];
	const read = (from: typeof source) =>
		readClaudeTurn(
			transcriptPath,
			from,
			windowTokens,
			typeof finalText === "string" ? finalText : undefined,
			usageLimits,
		);
	// scratchpadの無いsession（Claude Code 2.1.354の`-p`で観測した）のturnは、保存せずに1回だけ送る。
	const statePath = pad && join(pad.dir, `turns-${pad.sessionId}.json`);
	let send: (to: Destination) => Promise<SendOutcome | undefined>;
	if (statePath) {
		await queueTurn(statePath, source, read);
		send = (to) =>
			sendPendingTurns(statePath, to, deps.fetch, { isSendingUsageLimits });
	} else {
		const turn = await read(source);
		if (!turn) return;
		send = (to) => postItems(to, "v1/sessions/turns", [turn], deps.fetch);
	}
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false,
	});
	if (!destination) return;
	const outcome = await send(destination);
	if (outcome?.kind === "unauthorized")
		await reportRevokedKey(destination, input, deps);
	else if (outcome?.kind === "failed")
		report(deps, "session turn", `failed (${outcome.reason})`);
}

// 作業位置の送信とturnの送信は、一方の失敗で他方を止めない。
async function onStop(input: HookInput, deps: Deps): Promise<void> {
	// 最初のpromptより後に導入が失敗したsessionは、turnの終わりに示す。
	const installLine = await cliInstallFailureLine(input, deps).catch(
		logError(deps),
	);
	if (installLine) writeJson(deps, { systemMessage: installLine });
	await onLocationEvent("stop")(input, deps).catch(logError(deps));
	await sendTurn(input, deps);
}

// CwdChangedのstderrは利用者に示される（claude-code.md「作業位置に使うhook」）ため、失敗も書かない。
const silently =
	(handler: Handler): Handler =>
	(input, deps) =>
		handler(input, { ...deps, stderr: () => {} }).catch(() => {});

type Handler = (input: HookInput, deps: Deps) => Promise<void>;
// 過去の仕事を自前で数えるBashのcommandを拒む。stdoutへ書く拒否が、同期のhookとして効く。
async function onPreToolUse(input: HookInput, deps: Deps): Promise<void> {
	if (isSelfCountGuardOff(deps.env)) return;
	const toolInput = input.fields.tool_input;
	const command = isObject(toolInput) ? toolInput.command : undefined;
	if (typeof command !== "string") return;
	const reason = selfCountReason(command);
	if (reason !== undefined)
		deps.stdout(preToolUseDeny(selfCountDenial("claude_code", reason)));
}

// Agents Windowはsubagentの終わりを`subagentStop`で伝える。Agent toolの1回の呼び出しとして数える。
async function onSubagentStop(input: HookInput, deps: Deps): Promise<void> {
	const event =
		input.fields.status === "error" ? "post-tool-use-failure" : "post-tool-use";
	await onCountingEvent(event)(
		{ ...input, fields: { ...input.fields, tool_name: "Agent" } },
		deps,
	);
}

const HANDLERS = new Map<string, Handler>([
	["session-start", onSessionStart],
	["pre-tool-use", onPreToolUse],
	["user-prompt-submit", onUserPromptSubmit],
	["session-end", onSessionEnd],
	["subagent-stop", onSubagentStop],
	["session-wait", onWaitEvent],
	["cwd-changed", silently(onLocationEvent("cwd-changed"))],
	["work-location", onLocationEvent("post-tool-use")],
	["stop", onStop],
	...COUNTING_EVENTS.map(
		(event) => [event, onCountingEvent(event)] as [string, Handler],
	),
]);

// Agents WindowとAntigravityは、contextの外で`--agent`の値を知る手段を持たない。record-sessionのskillはClaude Codeと
// Codexの値だけを持つ。
const AGENT_NAMES = {
	grok_build: "Grok Build",
	antigravity: "Antigravity",
} as const;
const sessionAgentLine = (agent: NamedAgent) =>
	`In ${AGENT_NAMES[agent]}, pass \`--agent ${agent}\` to \`harnessforce session start\`.`;

const contextOf = (output: string) =>
	(
		JSON.parse(output) as {
			hookSpecificOutput?: { additionalContext?: string };
		}
	).hookSpecificOutput?.additionalContext;

// SessionStartの出力をAgents Windowの`additional_context`にする。他の出力（`systemMessage`）は、Agents Windowが持たない。
const agentsWindowStdout = (stdout: Deps["stdout"]) => (text: string) => {
	const context = contextOf(text);
	if (context === undefined) return;
	stdout(
		`${JSON.stringify({ additional_context: `${context}\n\n${sessionAgentLine("grok_build")}` })}\n`,
	);
};

/**
 * agent-coverage.md「Grok Build」「Antigravity」: Claude Code以外のagentの依存。端末の判定は同じCLIにそのagentとして尋ねる。
 * Grok BuildのTerminal UIは`SessionStart`の出力を使わず、他のeventの出力はClaude Codeの形として解釈されうるため、何も書かない。
 * Antigravityの出力は`runAntigravityHook`が書く。
 */
async function forOtherAgent(agent: NamedAgent, deps: Deps): Promise<Deps> {
	// 登録の控え、印、作業位置の置き場所。作れなければ、書き込みが失敗して送らないだけである。
	const dir = scratchDirOf(agent, deps.env);
	if (dir) {
		await mkdir(dir, { recursive: true }).catch(logError(deps));
		await removeExpiredFiles({ dir, sessionId: "" }, deps.now()).catch(
			logError(deps),
		);
	}
	return {
		...deps,
		stdout:
			agent === "antigravity"
				? deps.stdout
				: deps.namedAgent
					? agentsWindowStdout(deps.stdout)
					: () => {},
		readAllowance: (request) => deps.readAllowance({ ...request, agent }),
		reportUnauthorized: (report) =>
			deps.reportUnauthorized({ ...report, agent }),
		deliverWork: (delivery) => deps.deliverWork({ ...delivery, agent }),
	};
}

export async function runHook(
	event: string,
	rawInput: string,
	hookDeps: HookDeps,
): Promise<void> {
	if (hookDeps.namedAgent !== "antigravity")
		return runParsedHook(event, rawInput, hookDeps);
	// Antigravityは、何もしないhookにもJSONのobjectを1つ求める。
	let reply = antigravityReply(event);
	await runParsedHook(event, rawInput, {
		...hookDeps,
		// 利用者へ直接表示する`systemMessage`は持たないため、注入するcontextだけを返す。
		stdout: (text) => {
			const context = contextOf(text);
			if (context !== undefined)
				reply = injectedContext(
					`${context}\n\n${sessionAgentLine("antigravity")}`,
				);
		},
	}).catch((error) => hookDeps.stderr(`harnessforce: ${String(error)}\n`));
	hookDeps.stdout(`${JSON.stringify(reply)}\n`);
}

// Claude Codeと同じhookの引数を使い、Antigravityだけが異なる処理を持つevent。
const handlerFor = (event: string, agent: HookInput["agent"]) =>
	agent !== "antigravity"
		? HANDLERS.get(event)
		: event === "post-tool-use"
			? onAntigravityToolUse
			: event === "pre-invocation"
				? onPreInvocation
				: HANDLERS.get(event);

async function runParsedHook(
	event: string,
	rawInput: string,
	hookDeps: HookDeps,
): Promise<void> {
	const { namedAgent } = hookDeps;
	// この2つのagentのhookは、pluginのCLAUDE_PLUGIN_DATAを持たない。
	const env = namedAgent
		? {
				...hookDeps.env,
				CLAUDE_PLUGIN_DATA:
					namedAgent === "antigravity"
						? antigravityDataDir(hookDeps.homeDir)
						: agentsWindowDataDir(hookDeps.homeDir),
			}
		: hookDeps.env;
	const input = parseHookInput(rawInput, env, namedAgent);
	// catch-layers.md「自身のtelemetryを数えない」: 規則を作るagentのsessionは、何も送らず何も出力しない。
	if (!input || env.HARNESSFORCE_RULES_BUILD) return;
	const handler = handlerFor(event, input.agent);
	if (!handler) return;
	// Antigravityは、subagentの会話でもSessionStartを出す。親のSessionを登録し直さず、contextも注入しない。
	if (event === "session-start" && input.fields.is_subagent) return;
	// Harnessforceへの要求に版を申告し、応答の更新の状態を保存する（client-updates.md「版の申告」）。
	const deps: Deps = {
		...hookDeps,
		env,
		baseFetch: hookDeps.fetch,
		fetch: recordingFetch(
			hookDeps.fetch,
			hookDeps.client,
			pluginStatePath(env),
			hookDeps.now,
		),
	};
	// fail-open: どの失敗でもsessionを止めない。stderrはdebug logにだけ出る。
	await (input.agent === "claude_code"
		? Promise.resolve(deps)
		: forOtherAgent(input.agent, deps)
	)
		.then((own) => handler(input, own))
		.catch(logError(deps));
}
