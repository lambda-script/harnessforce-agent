import { MCP_PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { parseAllowedUrl, withoutExtras } from "@harnessforce/agent-core/url";
import { type Agent, parseDeviceChoices } from "../allow/choices.js";
import { acceptCopies, writeCopy } from "../allow/copy.js";
import { readBaseOf } from "../allow/refresh.js";
import { loggedInWorkspaceIds } from "../allow/state.js";
import {
	readDeviceSettings,
	updateDeviceSettings,
	withDeviceSettingsLock,
} from "../config/device-settings.js";
import { managedLines, readManagedFile } from "../config/managed-file.js";
import { isPresetName, PRESETS, type PresetName } from "../config/presets.js";
import {
	SCOPES_KEY,
	scopedDeviceSettings,
	scopeOfPreset,
} from "../config/scopes.js";
import {
	parseStoredApiToken,
	serializeApiToken,
} from "../credentials/api-token.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import {
	apiTokenAccount,
	apiTokenWorkspaceId,
	ingestKeyAccount,
	ingestOriginAccount,
	isIngestKeyAccount,
	type Keychain,
	type LoginKeychain,
	urlOriginAccount,
} from "../credentials/keychain.js";
import { readDeviceDestinations, readSettingsEnv } from "../destinations.js";
import { ensureForwarderOnWindows } from "../forward/helper.js";
import type { ForwardLaunch } from "../forward/launch.js";
import { chooseForwardPort } from "../forward/port.js";
import { prepareMaterial } from "../forward/store.js";
import {
	type AssignedRepository,
	listAssignedRepositories,
} from "../import/read-api.js";
import { type AgentRun, installClaudePlugin } from "../shared/agent-plugins.js";
import { applyClaudeMarketplace } from "../shared/claude-marketplace.js";
import {
	addClaudeUserServer,
	isPluginServer,
	mcpServerUrl,
	removeClaudeUserServer,
} from "../shared/claude-mcp-server.js";
import { collectionLimits } from "../shared/collection-limits.js";
import { formatChanges } from "../shared/config-diff.js";
import { fixedCliContext } from "../shared/fixed-cli.js";
import {
	type ContentSettings,
	hasManagedContentEnv,
	sha256Hex,
} from "../shared/login-settings.js";
import { mcpNextSteps } from "../shared/mcp-guide.js";
import {
	CONFIG_MESSAGES,
	changedMeanwhileMessage,
	codexAddFailedLine,
	codexNotes,
	contentEnabledMessage,
	foreignChangeMessage,
	keychainUnavailableMessage,
	kwalletUnlockHint,
	LOGIN_MESSAGES,
	type LoginMessage,
	listenFailedMessage,
	loginRequestFailedMessage,
	MCP_PLUGIN_INSTALLING,
	nonDefaultConnectionMessage,
	projectsMissingMessage,
	unknownProjectsMessage,
	userValueMessage,
} from "../shared/messages.js";
import { discoverAuthorizationEndpoint } from "../shared/metadata.js";
import {
	assertPinnable,
	checkCodexPin,
	claudeRef,
	codexPlugin,
	latestPluginVersion,
	movableTagLine,
	PinFailed,
	pinCodex,
} from "../shared/plugin-pin.js";
import {
	hasPluginAutoUpdate,
	hasWritableMarketplaces,
	marketplaceSourceArg,
	mcpPluginEntry,
	readUserSettings,
	userSettingsPath,
} from "../shared/settings.js";
import { ChangedMeanwhile, writeAllOrNothing } from "../shared/staged-write.js";
import { isStop, runUntilStop, stopWith } from "../shared/stop.js";
import {
	type AgentVersionReader,
	codexTooOldLine,
	outdatedCodexVersion,
} from "../status/agent-versions.js";
import {
	type Ask,
	type ChoiceFlags,
	foundAgents,
	type LoginChoices,
	resolveLoginChoices,
} from "./choices.js";
import {
	readConnection,
	removeConnection,
	writeConnection,
} from "./connection.js";
import {
	type CredentialOutcome,
	type Issued,
	requestCredentials,
} from "./credentials-api.js";
import type {
	Callback,
	CompletionStatus,
	Loopback,
	startLoopback,
} from "./loopback.js";
import { nextStepLine } from "./next-step.js";
import { createLoginSecrets, type LoginSecrets } from "./pkce.js";
import {
	CodexPlanFailed,
	type DecidePluginPin,
	ForeignChange,
	type IssuedValues,
	type LoginPlan,
	planLogin,
} from "./plan.js";
import {
	type ProjectChoice,
	presetOfAnswer,
	presetQuestion,
	presetScreen,
	projectIdsOf,
	projectsChoiceLines,
	projectsOf,
	projectsQuestion,
} from "./preset-screen.js";
import { removeRetiredUsageLimitsFiles } from "./retired-statusline.js";

export type LoginDeps = {
	env: Env;
	platform: NodeJS.Platform;
	keychain: Keychain;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	fetch: Fetch;
	openBrowser: (url: string) => Promise<boolean>;
	startLoopback: typeof startLoopback;
	homeDir: string;
	// managed settingsのfileの基点のdirectory。本文の変数を持つかを読む。
	managedDir: string;
	// 組織が配る`/etc/harnessforce/managed.json`の場所。読まない端末ではundefined。
	managedFile: string | undefined;
	// buildの入力で与えた既定の接続先（correlation.md「接続先」）。
	defaultUrl: string;
	callbackTimeoutMs: number;
	now: () => Date;
	// `harnessforce status`と同じ規則で`codex --version`を読む。
	agentVersion: AgentVersionReader;
	// `claude plugin`と`codex plugin`を起動する。MCP serverのpluginを入れ、pluginを固定する。
	agentRun: AgentRun;
	// GitHubとnpmのregistryへの問い合わせ（pluginの版の固定）。Harnessforceへの版の申告を付けない。
	lookupFetch: Fetch;
	sleep: (ms: number) => Promise<void>;
	// 転送口を起動し直すための、自身の起動のcommand。
	forwardSelf: ForwardLaunch["self"];
	// `127.0.0.1`の番号を排他で取れるか。loginが受け口の番号を決めるのに使う。
	isPortFree: (port: number) => Promise<boolean>;
	// 対話できる端末（stdinとstdoutがTTY）で、選ばれていない項目を聞く。対話できない端末ではundefined。
	ask: Ask | undefined;
};

// `harnessforce login`の引数。portが無ければloopbackのcallback portの既定を使う。
export type LoginArgs = {
	url: string | undefined;
	port: number | undefined;
	// `--no-plugin-auto-update`。`harnessforce config set plugin-auto-update off`と同じく、pluginを導入済みの版へ固定する。
	noPluginAutoUpdate: boolean;
	// `--plugin-version <version>`。固定した端末を、その版のtagへ固定し直す（client-collection-control.md「版の固定」）。
	pluginVersion: string | undefined;
	// `--dry-run`。書くfileと鍵と値の差分を示し、何も書かず、通信もしない。
	isDryRun: boolean;
	// `--preset`、`--send-content`、`--mcp`で渡された端末の選択。
	choices: ChoiceFlags;
	// `--projects`で渡された、送るProjectのkey。
	projects: string[] | undefined;
	// `--connect-only`。認証、keyの保存、許可の写しの取得だけを行い、agentの設定を書かない。
	isConnectOnly: boolean;
	// `--agent`と`--config-dir`。無ければ、端末で見つかったagentの既定の場所へ書く。
	target: LoginTarget | undefined;
};

/**
 * `--agent`はloginが書くagentを1つに絞る。`--config-dir`はそのagentの設定をそのdirectoryへ書き、directoryのscopeを記録する
 * （client-collection-control.md「config directoryごとの設定」）。scopeは`--preset`の構成で端末の設定を狭め、広げない。
 */
type LoginTarget = { agent: Agent; configDir: string | undefined };

const CONFIG_DIR_VARIABLES = {
	claude_code: "CLAUDE_CONFIG_DIR",
	codex: "CODEX_HOME",
} as const satisfies Record<Agent, string>;

// apps/webがあらかじめ登録した固定のpublic client。
const CLIENT_ID = "harnessforce-cli";
// loopbackのcallback portの既定。一般的なHTTPのport（correlation.md「CLI」）。
const DEFAULT_PORT = 8080;
// POST /api/v1/cli/credentialsが受け付けるrevoke_key_hashesとrevoke_api_token_hashesの上限。
const MAX_REVOKE_HASHES = 100;

const stop = (message: LoginMessage): never =>
	stopWith(LOGIN_MESSAGES[message]);

export function login(args: LoginArgs, loginDeps: LoginDeps): Promise<number> {
	const configDir = args.target?.configDir;
	// config directoryを渡したloginは、agentがそのdirectoryで動くときと同じ場所へ書く。
	const deps =
		args.target === undefined || configDir === undefined
			? loginDeps
			: {
					...loginDeps,
					env: {
						...loginDeps.env,
						[CONFIG_DIR_VARIABLES[args.target.agent]]: configDir,
					},
				};
	return runUntilStop(async () => {
		const outcome = await runLogin(args, deps);
		if (outcome.kind === "dry-run") return 0;
		if (outcome.kind === "connected") {
			deps.stdout(`${outcome.lines.join("\n")}\n`);
			return outcome.code;
		}
		const {
			accessToken,
			workspaceId,
			codexPath,
			connection,
			isKernelKeyring,
			isPluginAutoUpdateOn,
			pinNotice,
			codexPinVersion,
			mcpSetup,
			repositories,
			hasNoProject,
			isImporting,
		} = outcome;
		// 新しいkeyを保存したので、前のkeyが401で拒否された印を外す。一覧を取得できないloginの後も、背景の取得が写しを書ける。
		await acceptCopies(deps.homeDir, workspaceId).catch(() => undefined);
		// 既定の本番以外へ向けた端末で、利用者が接続先に気づけるようにする。既定のときは何も足さない。
		if (connection !== withoutExtras(new URL(deps.defaultUrl)))
			deps.stdout(`${nonDefaultConnectionMessage(connection)}\n`);
		// headers_helperを持たない版のCodexはAuthorizationを付けずに送り、ingestに拒否される。
		const oldCodex =
			codexPath === undefined
				? undefined
				: await outdatedCodexVersion(deps.agentVersion);
		// 保存先がdiskに残らないことを知らないと、再起動の後にテレメトリが届かない理由を見つけられない。
		const lines = [
			LOGIN_MESSAGES.success,
			...(isKernelKeyring ? [LOGIN_MESSAGES.savedToKernelKeyring] : []),
			...(isPluginAutoUpdateOn ? [LOGIN_MESSAGES.pluginAutoUpdateOn] : []),
			...(pinNotice === undefined ? [] : [pinNotice]),
			...(codexPath === undefined
				? []
				: [codexNotes(codexPath, codexPinVersion)]),
			...mcpNextSteps(mcpSetup.agents, mcpSetup),
			...(oldCodex === undefined ? [] : [codexTooOldLine(oldCodex)]),
			...(hasNoProject ? [LOGIN_MESSAGES.noProject] : []),
			accessToken === undefined
				? LOGIN_MESSAGES.next
				: await nextStepLine(
						new URL(connection),
						accessToken,
						deps.fetch,
						repositories,
					),
		].filter(
			// 過去のsessionを取り込まない構成（metadata）と、Projectが無いWorkspaceには、importを勧めない。
			(line) => line !== LOGIN_MESSAGES.next || (isImporting && !hasNoProject),
		);
		deps.stdout(`${lines.join("\n")}\n`);
		return 0;
	}, deps.stderr);
}

type LoggedIn = {
	kind: "logged-in";
	// Read APIを読むaccess token。認証をやり直さず、keychainのtokenも使えなかった場合はundefined。
	accessToken: string | undefined;
	workspaceId: string;
	// Codexを選んでいない端末は`config.toml`を書かず、undefined。
	codexPath: string | undefined;
	connection: string;
	isKernelKeyring: boolean;
	isPluginAutoUpdateOn: boolean;
	pinNotice: string | undefined;
	// pluginを固定する端末で、Codexのpluginを入れる案内の`--ref`の版。固定しなければundefined。
	codexPinVersion: string | null | undefined;
	mcpSetup: McpSetup;
	// 接続の後に読んだ許可の一覧。読めなければundefined。
	repositories: AssignedRepository[] | undefined;
	// WorkspaceにProjectが無く、構成だけを選んだ。
	hasNoProject: boolean;
	// 選んだ構成が過去のsessionを取り込む。この仕様より前の端末は、従来どおり取り込む。
	isImporting: boolean;
};

// agentの設定を書かずに終えた（`--connect-only`、構成を選ばなかった、送るProjectが決まらない）。示す行を持つ。
type ConnectedOnly = { kind: "connected"; lines: string[]; code: number };

type LoginOutcome = LoggedIn | ConnectedOnly | { kind: "dry-run" };

type Chosen = { choices: LoginChoices; additions: Record<string, unknown> };

// 接続だけを行う。agentの設定を書かず、`config.json`へは宛先とloginしたWorkspaceだけを書く。
const CONNECT_ONLY: Chosen = {
	choices: { agents: new Set(), sendContent: false, mcp: false },
	additions: {},
};

// loginの前に決まった選択。構成を選んでいない対話できる端末は、接続の後に構成の画面で聞く。
type Choice =
	| { kind: "chosen"; chosen: Chosen }
	| { kind: "ask"; additions: Record<string, unknown> };

/** 端末の選択を決める。対話できない端末で構成が決まらなければ、何も書かずに必要なflagを示して終える。 */
async function chooseOrStop(args: LoginArgs, deps: LoginDeps): Promise<Choice> {
	if (args.isConnectOnly) return { kind: "chosen", chosen: CONNECT_ONLY };
	const managedPreset = await managedPresetOrStop(args.choices.preset, deps);
	if (args.target !== undefined)
		return {
			kind: "chosen",
			chosen: await targetChoice(args, args.target, deps, managedPreset),
		};
	const resolved = await resolveLoginChoices(
		await readDeviceSettings(deps.homeDir),
		args.choices,
		{ env: deps.env, homeDir: deps.homeDir },
		managedPreset,
	);
	if (resolved.kind === "unreadable") return stop("deviceSettingsUnwritable");
	if (resolved.kind === "ok")
		return {
			kind: "chosen",
			chosen: { ...resolved, additions: withFlags(resolved.additions, args) },
		};
	if (deps.ask !== undefined && !args.isDryRun)
		return { kind: "ask", additions: resolved.additions };
	// 配られた構成がある端末では、渡すべき構成がそれだけであることを示す。
	return stop(
		managedPreset === undefined ? "presetMissing" : "presetNotManaged",
	);
}

/**
 * `--agent`を渡したloginの選択。端末の構成を選び直さず、端末で構成を選んでいなければ止める。`--config-dir`を渡せば、
 * `--preset`の構成をそのdirectoryのscopeとして記録し、scopeで狭めた本文の送信の設定でagentの設定を書く。
 */
async function targetChoice(
	args: LoginArgs,
	target: LoginTarget,
	deps: LoginDeps,
	managedPreset: PresetName | undefined,
): Promise<Chosen> {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") return stop("deviceSettingsUnwritable");
	const { agent, configDir } = target;
	const scopes = device.value[SCOPES_KEY] ?? {};
	if (!isObject(scopes)) return stop("deviceSettingsUnwritable");
	const additions: Record<string, unknown> =
		configDir === undefined
			? {}
			: {
					[SCOPES_KEY]: {
						...scopes,
						// 構成を渡さなければ、前に記録したscopeを保つ。消すと、そのdirectoryは端末の設定まで広がる。
						[configDir]:
							args.choices.preset === undefined
								? (scopes[configDir] ?? {})
								: scopeOfPreset(args.choices.preset),
					},
				};
	const settings =
		configDir === undefined
			? device
			: scopedDeviceSettings(
					{ kind: "ok", value: { ...device.value, ...additions } },
					configDir,
				);
	const resolved = await resolveLoginChoices(
		settings,
		{},
		{ env: deps.env, homeDir: deps.homeDir },
		managedPreset,
	);
	if (resolved.kind === "unreadable") return stop("deviceSettingsUnwritable");
	if (resolved.kind === "needsPreset") return stop("targetNeedsPreset");
	// 端末が選んだagentの中から絞る。`agents`の無い端末は、渡されたagentを対象にする。
	const isSelected =
		device.value.agents === undefined ||
		parseDeviceChoices(device).agents.has(agent);
	if (!isSelected) return stop("targetAgentNotSelected");
	return {
		choices: {
			agents: new Set([agent]),
			sendContent: resolved.choices.sendContent,
			mcp: resolved.choices.mcp,
		},
		additions: withFlags(additions, args),
	};
}

// `--no-plugin-auto-update`と`--plugin-version`（どちらも版の固定を求める操作）を、構成が展開する既定より優先し、user settingsと
// `config.json`を揃える。揃えないと`config get plugin-auto-update`がonを示し、Codexの案内に`--ref`が付かない。`--dry-run`の表示も同じ値にする。
function withFlags(
	additions: Record<string, unknown>,
	args: LoginArgs,
): Record<string, unknown> {
	const { send_usage_limits: sendUsageLimits } = args.choices;
	return {
		...additions,
		...(sendUsageLimits === undefined
			? {}
			: { send_usage_limits: sendUsageLimits }),
		...(args.noPluginAutoUpdate || args.pluginVersion !== undefined
			? { plugin_auto_update: false }
			: {}),
	};
}

// 組織が配った構成。配られた構成と違う`--preset`と、読めないfileでは、何も書かずに終える。
async function managedPresetOrStop(
	flagged: PresetName | undefined,
	deps: LoginDeps,
): Promise<PresetName | undefined> {
	const managed = await readManagedFile(deps.managedFile);
	if (managed.kind === "invalid") return stop("managedFileInvalid");
	const managedPreset = managed.kind === "ok" ? managed.preset : undefined;
	if (
		managedPreset !== undefined &&
		flagged !== undefined &&
		flagged !== managedPreset
	)
		return stop("presetNotManaged");
	return managedPreset;
}

// 接続の後に聞く端末の、keyを発行する前の確かめに使う選択。本文もMCP serverも使わない構成で、書けないfileを先に見つける。
function provisionalOf(choice: Choice): Chosen {
	if (choice.kind === "chosen") return choice.chosen;
	const agents = Array.isArray(choice.additions.agents)
		? (choice.additions.agents as Agent[])
		: [];
	return {
		choices: { agents: new Set(agents), sendContent: false, mcp: false },
		additions: choice.additions,
	};
}

// `--dry-run`の発行された値の代わり。前のloginの記録が無ければ、接続先とloginで決まるWorkspaceの目印で代える。
// 本文の区分は、Workspaceが両方を保存するものとして示す（本文を送らない端末では、どれも`0`と`false`になる）。
const DRY_RUN_WORKSPACE = "<workspace chosen at login>";

async function dryRunValues(
	connection: string,
	deps: LoginDeps,
): Promise<IssuedValues> {
	const recorded = await readDeviceDestinations(deps.homeDir);
	return {
		workspaceId: recorded.HARNESSFORCE_WORKSPACE_ID ?? DRY_RUN_WORKSPACE,
		ingestEndpoint: recorded.HARNESSFORCE_ENDPOINT ?? connection,
		content: {
			isPromptsStored: true,
			isModelAndToolsStored: true,
			visibility: "all_members",
			retentionDays: 30,
		},
	};
}

async function plan(
	issued: IssuedValues,
	connection: string,
	chosen: Chosen,
	args: LoginArgs,
	deps: LoginDeps,
	// 発行される値の代わりで求める確かめ。backupを書かない。止めるときの文は`--dry-run`かで選ぶ。
	isRehearsal = false,
): Promise<LoginPlan> {
	const loggedIn = await loggedInWorkspaceIds(deps.env, deps.homeDir);
	try {
		await checkPluginVersion(args, deps);
		return await planLogin(
			{
				issued,
				connection,
				choices: chosen.choices,
				additions: chosen.additions,
				decidePluginPin: pluginPinDecider(args, deps),
				isMcpRequested:
					chosen.choices.mcp &&
					args.target === undefined &&
					(args.choices.mcp === true || args.choices.preset !== undefined),
				isMcpPluginServer: isPluginServer(connection, deps.defaultUrl),
				isDryRun: args.isDryRun || isRehearsal,
			},
			loggedIn.filter((id) => id !== DRY_RUN_WORKSPACE),
			{
				env: deps.env,
				homeDir: deps.homeDir,
				now: deps.now,
				context: fixedCliContext(deps),
				choosePort: () =>
					chooseForwardPort(deps.env, deps.homeDir, deps.isPortFree),
			},
		);
	} catch (error) {
		if (error instanceof ForeignChange)
			return stopWith(foreignChangeMessage(error.file, error.keys));
		if (isStop(error)) throw error;
		if (error instanceof CodexPlanFailed) return stop("codexSaveFailed");
		if (error instanceof PinFailed) return stopWith(error.line);
		// keyを発行する前の確かめと`--dry-run`では、keyは無い。読めないfileがあることを示す。
		return stop(
			args.isDryRun || isRehearsal ? "settingsUnreadable" : "saveFailed",
		);
	}
}

// 書くfileと鍵と値の差分。差分が無ければ、書き換えるものが無いことを示す。
function diffLines(plan: LoginPlan): string[] {
	const lines = plan.files.flatMap((file) =>
		formatChanges(file.label, file.changes),
	);
	return lines.length > 0 ? lines : [LOGIN_MESSAGES.noChanges];
}

// 接続の結果。認証をやり直さなかった場合（`--connect-only`の記録を使う）、keyは前の実行が保存済みである。
type Connected = {
	issued: IssuedValues;
	accessToken: string | undefined;
	isKernelKeyring: boolean;
	// 発行したkeyとtokenを保存する。書くfileを先に求め、書けると分かってから呼ぶ。認証をやり直さなかった場合はundefined。
	save: (() => Promise<void>) | undefined;
};

async function runLogin(
	args: LoginArgs,
	deps: LoginDeps,
): Promise<LoginOutcome> {
	const port = args.port ?? DEFAULT_PORT;
	const base =
		parseAllowedUrl(args.url ?? deps.defaultUrl) ?? stop("invalidUrl");
	// settingsへは送信先と同じくscheme、host、port、pathだけを書き、userinfoを残さない。
	const recordedUrl = withoutExtras(base);
	const settingsPath = userSettingsPath(deps.env, deps.homeDir);
	// keyを保存する前に、形の版を持つ`config.json`を書く。新しく導入した端末が途中で止まっても、この仕様より前の端末と
	// 判定されないためである（client-collection-control.md「loginが聞くこと、書くもの」）。
	const versioned = args.isDryRun
		? "ok"
		: await updateDeviceSettings(deps.homeDir, (current) => current);
	if (versioned === "busy") stop("deviceSettingsBusy");
	if (versioned !== "ok") stop("deviceSettingsUnwritable");
	const choice = await chooseOrStop(args, deps);
	const provisional = provisionalOf(choice);
	// 発行した後に保存で失敗し、再実行のたびにkeyを入れ替えることを避けるため、ログインの前に確かめる。
	if (provisional.choices.agents.has("claude_code")) {
		const settings = await readUserSettings(settingsPath);
		if (
			settings.kind === "invalid" ||
			!hasWritableMarketplaces(settings.settings)
		)
			stop("settingsUnreadable");
	}
	// 発行される値の代わりで一度求める。Harnessforceの値以外を変える差分と書けないfileは、発行された値によらないため、
	// 前のkeyを失効させる要求の前にここで止まる。
	const rehearsal = await plan(
		await dryRunValues(recordedUrl, deps),
		recordedUrl,
		provisional,
		args,
		deps,
		true,
	);
	if (args.isDryRun) {
		deps.stdout(
			`${[LOGIN_MESSAGES.dryRun, ...diffLines(rehearsal), ...userValueLines(rehearsal)].join("\n")}\n`,
		);
		return { kind: "dry-run" };
	}
	const reused = args.isConnectOnly
		? undefined
		: await readConnection(deps.homeDir, recordedUrl, deps.now().getTime());
	const connected =
		reused === undefined
			? await connect(base, recordedUrl, port, settingsPath, deps)
			: {
					issued: reused,
					accessToken: await keychainAccessToken(reused.workspaceId, deps),
					isKernelKeyring: false,
					save: undefined,
				};
	return apply(args, deps, recordedUrl, choice, connected);
}

// correlation.md「CLI」の手順2から5: ブラウザで認証し、keyとtokenを発行させて保存する。ブラウザへは保存の後に完了を返す。
async function connect(
	base: URL,
	recordedUrl: string,
	port: number,
	settingsPath: string,
	deps: LoginDeps,
): Promise<Connected> {
	// 前回のloginのWorkspaceは`config.json`が正で、この鍵を書かない前の版の端末だけuser settingsから読む。
	const previousWorkspaceId =
		(await readDeviceDestinations(deps.homeDir)).HARNESSFORCE_WORKSPACE_ID ??
		(await readSettingsEnv(settingsPath)).HARNESSFORCE_WORKSPACE_ID;
	const store = await openKeychain(deps, previousWorkspaceId);
	const revoke = revokeHashes(store);
	const discovered = await discoverAuthorizationEndpoint(base, deps.fetch);
	if (discovered.kind !== "ok")
		return stopWith(loginRequestFailedMessage(discovered));
	const authorizationEndpoint = discovered.endpoint;
	const secrets = createLoginSecrets();
	const { code, redirectUri, loopback } = await logIn(
		authorizationEndpoint,
		secrets,
		port,
		new URL(recordedUrl).origin,
		deps,
	);
	// callbackへの応答は、結果が決まるまで保留している。どの終端でも完了画面へ移して閉じる。
	let completion: CompletionStatus = "failed";
	try {
		const outcome = await requestCredentials(
			base,
			{
				code,
				code_verifier: secrets.codeVerifier,
				client_id: CLIENT_ID,
				redirect_uri: redirectUri,
				revoke_key_hashes: revoke.keyHashes,
				revoke_api_token_hashes: revoke.apiTokenHashes,
			},
			deps.fetch,
		);
		if (outcome.kind === "viewer") completion = "viewer";
		const issued = issuedOrStop(outcome);
		// 接続は済んだ。続けて許可の一覧を読むため、ブラウザへの応答を保留したままにしない。
		completion = "connected";
		loopback.finish({ status: completion, workspaceId: issued.workspaceId });
		return {
			issued,
			accessToken: issued.apiToken.accessToken,
			isKernelKeyring: store.isKernelKeyring,
			save: () =>
				saveCredentials(issued, recordedUrl, store).catch((error: unknown) => {
					if (isStop(error)) throw error;
					return stop("saveFailed");
				}),
		};
	} finally {
		loopback.finish({ status: completion });
	}
}

// `--connect-only`の後のloginは、保存済みのApiTokenでRead APIを読む。読めなくても書き込みは続ける。
async function keychainAccessToken(
	workspaceId: string,
	deps: LoginDeps,
): Promise<string | undefined> {
	const readBase = await readBaseOf(workspaceId, deps).catch(() => undefined);
	if (readBase === undefined) return undefined;
	const session = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
		readBase,
		fetch: deps.fetch,
		now: () => deps.now().getTime(),
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	});
	const outcome = await session
		.withToken(
			async (accessToken) => accessToken,
			() => false,
		)
		.catch(() => undefined);
	return outcome?.kind === "ok" ? outcome.value : undefined;
}

// 接続の後: 許可の一覧を読み、構成とProjectを決め、agentの設定を書く。
async function apply(
	args: LoginArgs,
	deps: LoginDeps,
	recordedUrl: string,
	choice: Choice,
	connected: Connected,
): Promise<LoginOutcome> {
	const { issued, accessToken } = connected;
	const listed =
		accessToken === undefined
			? undefined
			: await listAssignedRepositories(
					new URL(recordedUrl),
					accessToken,
					deps.fetch,
				).catch(() => undefined);
	const repositories = listed?.kind === "ok" ? listed.value : undefined;
	// 一覧は、loginしたWorkspaceの許可の写しにもする。書けなくても、次のhookとhelperが取得し直す。
	if (repositories !== undefined)
		await writeCopy(
			deps.homeDir,
			issued.workspaceId,
			repositories,
			deps.now().getTime(),
		).catch(() => undefined);
	const projects = repositories === undefined ? [] : projectsOf(repositories);
	const managed = await readManagedFile(deps.managedFile);
	const managedPreset = managed.kind === "ok" ? managed.preset : undefined;
	const limits = collectionLimits(
		await foundAgents(deps.env, deps.homeDir),
		deps.platform,
	);
	const current = await readDeviceSettings(deps.homeDir);
	const screen = () =>
		presetScreen({
			projects,
			content: issued.content,
			managedPreset,
			limits,
			device: current.kind === "unreadable" ? {} : current.value,
		});

	// agentの設定を書かずに終える。続けて`harnessforce login`を実行すれば、認証をやり直さずに書く。
	const connectOnly = async (
		lines: string[],
		code = 0,
	): Promise<ConnectedOnly> => {
		await writePlanned(
			await plan(issued, recordedUrl, CONNECT_ONLY, args, deps),
			args,
			deps,
			issued,
			recordedUrl,
			CONNECT_ONLY,
			connected.save,
		);
		await writeConnection(deps.homeDir, {
			...issued,
			url: recordedUrl,
			connectedAtMs: deps.now().getTime(),
		}).catch(() => undefined);
		return {
			kind: "connected",
			lines: connected.isKernelKeyring
				? [...lines, LOGIN_MESSAGES.savedToKernelKeyring]
				: lines,
			code,
		};
	};
	// 一覧を読めなければ、Projectが無いと示さず、構成も同意も書かない。keyは保存し、次のloginが認証をやり直さずに聞く。
	const unreadable = () => connectOnly([LOGIN_MESSAGES.projectsUnreadable], 1);

	if (args.isConnectOnly)
		return repositories === undefined
			? unreadable()
			: connectOnly([
					...managedLines(managed),
					LOGIN_MESSAGES.connected,
					"",
					screen(),
					...projectsChoiceLines(projects),
				]);

	let chosen: Chosen;
	// `--agent`を渡したloginの`--preset`は、端末ではなくconfig directoryの構成である。
	let presetChosenNow =
		args.choices.preset !== undefined && args.target === undefined;
	if (choice.kind === "chosen") chosen = choice.chosen;
	else {
		if (repositories === undefined) return unreadable();
		const preset = await askPreset(screen(), deps.ask, managedPreset);
		// 発行したkeyは保存し、次の`harnessforce login --preset`が認証をやり直さずに書けるようにする。
		if (preset === undefined)
			return connectOnly([LOGIN_MESSAGES.presetMissing], 1);
		if (preset === "not_now") return connectOnly([LOGIN_MESSAGES.notNow]);
		const resolved = await resolveLoginChoices(
			await readDeviceSettings(deps.homeDir),
			{ ...args.choices, preset },
			{ env: deps.env, homeDir: deps.homeDir },
			managedPreset,
		);
		if (resolved.kind !== "ok")
			return connectOnly([LOGIN_MESSAGES.deviceSettingsUnwritable], 1);
		chosen = { ...resolved, additions: withFlags(resolved.additions, args) };
		presetChosenNow = true;
	}

	// 構成を選んだ時に、送るProjectへの同意まで済ませる（client-collection-control.md「setupが聞くこと」）。
	// `harnessforce config preset`で構成だけを選んだ端末も、このWorkspaceへの同意が無ければここで決める。
	let hasNoProject = false;
	// 一覧を読めなければ、今選んだ構成とProjectは書かずに止め、前に選んだ構成だけの端末は従来どおり書き続ける。
	const mustConsent = presetChosenNow || args.projects !== undefined;
	if (mustConsent && repositories === undefined) return unreadable();
	if (
		repositories !== undefined &&
		(mustConsent ||
			(projects.length > 0 &&
				(await lacksConsent(deps.homeDir, issued.workspaceId))))
	) {
		{
			const consented = await consentedProjects(projects, args, deps);
			if (consented.kind === "unknown")
				return connectOnly(
					[unknownProjectsMessage(consented.keys, projects)],
					1,
				);
			if (consented.kind === "missing")
				return connectOnly([projectsMissingMessage(projects)], 1);
			hasNoProject = projects.length === 0;
			chosen = {
				...chosen,
				additions: {
					...chosen.additions,
					include_projects: await withConsent(
						deps.homeDir,
						issued.workspaceId,
						consented.ids,
					),
				},
			};
		}
	}

	const planned = await writePlanned(
		await plan(issued, recordedUrl, chosen, args, deps),
		args,
		deps,
		issued,
		recordedUrl,
		chosen,
		connected.save,
	);
	await removeConnection(deps.homeDir);
	// 書いた固定を、Claude Codeが取得済みのmarketplaceの写しへ当ててから、MCP serverのpluginを同じ写しから入れる。
	if (
		planned.claudePin !== undefined &&
		!(await applyClaudeMarketplace(
			deps.agentRun,
			userSettingsPath(deps.env, deps.homeDir),
			planned.claudePin,
		))
	)
		deps.stderr(`${LOGIN_MESSAGES.claudeMarketplaceNotSynced}\n`);
	const mcpSetup = await installMcpPlugin(chosen, recordedUrl, deps);
	const codexPinVersion = chosen.choices.agents.has("codex")
		? await pinCodexAtLogin(args, deps)
		: undefined;
	// 発行と保存は済んでいるため、Workspaceが本文を保存しないことを失敗とせず、設定の場所を示す。
	const sendContent = chosen.choices.sendContent;
	deps.stdout(`${contentNotice(issued.content, sendContent)}\n`);
	// 止め方の文の通りに操作しても、managed settingsの値が優先されて止まらないことを続けて示す。
	if (
		isContentEnabled(issued.content, sendContent) &&
		(await hasManagedContentEnv(deps.managedDir))
	)
		deps.stdout(`${CONFIG_MESSAGES.managed}\n`);
	return {
		kind: "logged-in",
		accessToken,
		workspaceId: issued.workspaceId,
		codexPath: planned.codex?.path,
		connection: recordedUrl,
		isKernelKeyring: connected.isKernelKeyring,
		isPluginAutoUpdateOn: planned.isPluginAutoUpdateOn,
		pinNotice: planned.pinNotice,
		codexPinVersion,
		mcpSetup,
		repositories,
		hasNoProject,
		isImporting: await isImportingPreset(deps.homeDir),
	};
}

// `--plugin-version`の版が固定に使えるかを、何かを書く前に1回だけ確かめる。Codexのmarketplaceを外した後に失敗させない。
const pluginVersionChecks = new WeakMap<LoginArgs, Promise<void>>();
function checkPluginVersion(args: LoginArgs, deps: LoginDeps): Promise<void> {
	if (args.pluginVersion === undefined) return Promise.resolve();
	if (args.isDryRun) {
		const version = args.pluginVersion;
		return Promise.resolve().then(() => assertPinnable(version));
	}
	let pending = pluginVersionChecks.get(args);
	if (pending === undefined) {
		pending = checkCodexPin(deps.lookupFetch, args.pluginVersion);
		pluginVersionChecks.set(args, pending);
	}
	return pending;
}

// 固定する版の問い合わせ（`claude plugin list`、npm、GitHub）は、1回のloginで1回だけ行う。判定は、keyを発行する前の確かめと
// 書く前の計画のそれぞれで、その時点の`plugin_auto_update`（対話で選んだ構成を含む）からやり直す。
const pinRefs = new WeakMap<LoginArgs, ReturnType<typeof claudeRef>>();

/**
 * client-updates.md「Claude Codeのplugin」: entryが無いか`autoUpdate`が真偽値でない場合だけ、`plugin_auto_update`の値で書く。
 * `--plugin-version`と`--no-plugin-auto-update`は、利用者が固定を求めた操作であり、真偽値があっても書く。
 */
function pluginPinDecider(args: LoginArgs, deps: LoginDeps): DecidePluginPin {
	return async (settings, pluginAutoUpdate, isFirstChoice) => {
		const none = { pin: undefined, notice: undefined };
		const isRequested =
			args.pluginVersion !== undefined || args.noPluginAutoUpdate;
		if (!isRequested && hasPluginAutoUpdate(settings)) return none;
		if (!isRequested && typeof pluginAutoUpdate !== "boolean") return none;
		if (!isRequested && pluginAutoUpdate === true)
			return { pin: { autoUpdate: true }, notice: undefined };
		// `--dry-run`は通信しないため、固定するcommitを問い合わせず、置き換える形で示す。
		if (args.isDryRun)
			return {
				pin: {
					autoUpdate: false,
					ref: `<commit of @harnessforce/claude-code-plugin@${args.pluginVersion ?? "<version>"}>`,
				},
				notice: undefined,
			};
		let pending = pinRefs.get(args);
		if (pending === undefined) {
			pending = claudeRef(pinDepsOf(deps), args.pluginVersion);
			pinRefs.set(args, pending);
		}
		// 固定を求めたのが、このloginで構成が最初に展開した既定だけなら、固定できなくてもloginを止めない。止めると、
		// 問い合わせ先に届かない端末では構成を選ぶloginが通らず、対話の経路では発行したkeyを保存できない。利用者が
		// flagか`harnessforce config set`で選んだ固定は、固定できなければ従来どおり止める。
		const ref =
			isRequested || !isFirstChoice
				? await pending
				: await pending.catch((error: unknown) => {
						if (error instanceof PinFailed) return error;
						throw error;
					});
		if (ref instanceof PinFailed)
			return { pin: undefined, notice: LOGIN_MESSAGES.pluginPinSkipped };
		return {
			pin: { autoUpdate: false, ref: ref.ref },
			notice: ref.isTagName ? movableTagLine(ref) : undefined,
		};
	};
}

const pinDepsOf = (deps: LoginDeps) => ({
	agentRun: deps.agentRun,
	agentVersion: deps.agentVersion,
	lookupFetch: deps.lookupFetch,
});

/**
 * client-collection-control.md「版の固定」のCodex: loginは登録済みのmarketplaceの`--ref`を変えない。`--plugin-version`だけは、
 * pluginが入っていればその版のtagで付け直す。固定する端末では、pluginを入れる案内に付ける`--ref`の版を返す。
 */
async function pinCodexAtLogin(
	args: LoginArgs,
	deps: LoginDeps,
): Promise<string | null | undefined> {
	if (args.pluginVersion !== undefined) {
		const installed = await codexPlugin(deps.agentRun);
		if (installed.kind === "installed") {
			const pinned = await pinCodex(deps.agentRun, args.pluginVersion);
			if (pinned.kind === "add-failed")
				deps.stderr(`${codexAddFailedLine(pinned.retry)}\n`);
			if (pinned.kind === "remove-failed")
				deps.stderr(`${LOGIN_MESSAGES.codexPinFailed}\n`);
		}
	}
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable" || device.value.plugin_auto_update !== false)
		return undefined;
	// 最新版を読めなければ、版を置き換える形で示す。
	return (
		args.pluginVersion ?? (await latestPluginVersion(deps.lookupFetch)) ?? null
	);
}

// client-collection-control.md「MCP serverの切り替え」: MCP serverを有効にした端末で、利用者が打つcommandを増やさない。
// 入れられなくても接続と鍵の保存は済んでいるため、loginを失敗にせず、残る手順を示す。返すのは、残りの手順を示すagent。
async function installMcpPlugin(
	chosen: Chosen,
	connection: string,
	deps: LoginDeps,
): Promise<McpSetup> {
	const none: McpSetup = { agents: [], isInstalling: false };
	if (!chosen.choices.mcp) return none;
	const codex: Agent[] = chosen.choices.agents.has("codex") ? ["codex"] : [];
	if (!chosen.choices.agents.has("claude_code"))
		return { agents: codex, isInstalling: false };
	if (!isPluginServer(connection, deps.defaultUrl))
		return addUserServer(mcpServerUrl(connection), codex, deps);
	// 前に別の接続先へloginしたときに足したserverを消し、pluginのserverと並べない。
	await removeClaudeUserServer(deps.agentRun);
	const read = await readUserSettings(userSettingsPath(deps.env, deps.homeDir));
	const settings = read.kind === "ok" ? read.settings : {};
	const installed = await installClaudePlugin(deps.agentRun, MCP_PLUGIN_ID, {
		marketplaceSource: marketplaceSourceArg(settings),
		onInstall: () => deps.stderr(`${MCP_PLUGIN_INSTALLING}\n`),
	});
	if (installed === "failed")
		deps.stdout(`${LOGIN_MESSAGES.mcpPluginInstallFailed}\n`);
	// `/plugin`で外したままの端末では、Claude Codeの手順を示しても使えない。
	const isUsable = installed !== "failed" && mcpPluginEntry(settings) === true;
	return {
		agents: isUsable ? ["claude_code", ...codex] : codex,
		isInstalling: installed === "no-agent" || installed === "deferred",
	};
}

const userServerAddedLine = (server: string) =>
	`Claude Code: added the MCP server harnessforce for ${server} to the user scope, because the harnessforce-mcp plugin connects only to the default endpoint`;
const userServerFailedLine = (server: string) =>
	`The MCP server is on, but \`claude mcp add\` could not add the MCP server harnessforce for ${server} to Claude Code, so Claude Code has no MCP tools yet. Run \`harnessforce config set mcp on\` once \`claude\` works on this machine`;

// buildと別の接続先へloginした端末: pluginはbuildの接続先を指すため、loginした接続先のserverをuser scopeに足す。
async function addUserServer(
	server: string,
	codex: Agent[],
	deps: LoginDeps,
): Promise<McpSetup> {
	const added = await addClaudeUserServer(deps.agentRun, server);
	if (added !== "added") {
		deps.stdout(`${userServerFailedLine(server)}\n`);
		return { agents: codex, isInstalling: false };
	}
	deps.stdout(`${userServerAddedLine(server)}\n`);
	return {
		agents: ["claude_code", ...codex],
		isInstalling: false,
		isClaudeUserServer: true,
	};
}

type McpSetup = {
	agents: Agent[];
	isInstalling: boolean;
	isClaudeUserServer?: boolean;
};

async function isImportingPreset(homeDir: string): Promise<boolean> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind !== "ok") return true;
	const { preset } = settings.value;
	return isPresetName(preset) ? PRESETS[preset].isImporting : true;
}

const ASK_LIMIT = 3;

// 構成の画面を示して聞く。答えになるまで聞き直し、入力が終わればundefined。
async function askPreset(
	screen: string,
	ask: Ask | undefined,
	managedPreset: PresetName | undefined,
): Promise<PresetName | "not_now" | undefined> {
	if (ask === undefined) return undefined;
	for (let i = 0; i < ASK_LIMIT; i += 1) {
		const answer = await ask(
			`${i === 0 ? `${screen}\n\n` : ""}${presetQuestion(managedPreset)}`,
		);
		if (answer === undefined) return undefined;
		const preset = presetOfAnswer(answer, managedPreset);
		if (preset !== undefined) return preset;
	}
	return undefined;
}

type Consented =
	| { kind: "ok"; ids: string[] }
	| { kind: "missing" }
	| { kind: "unknown"; keys: string[] };

// 構成を選んだ端末で、loginしたWorkspaceへの同意（`include_projects`の項目）が無い。
async function lacksConsent(
	homeDir: string,
	workspaceId: string,
): Promise<boolean> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind !== "ok" || !isPresetName(settings.value.preset))
		return false;
	const consent = settings.value.include_projects;
	return !isObject(consent) || consent[workspaceId] === undefined;
}

// 送るProject。1つならそれ、無ければ空。2つ以上なら`--projects`か、対話できる端末では一覧から聞く。
async function consentedProjects(
	projects: readonly ProjectChoice[],
	args: LoginArgs,
	deps: LoginDeps,
): Promise<Consented> {
	if (args.projects !== undefined) {
		const found = projectIdsOf(projects, args.projects.join(","));
		return found;
	}
	const [only] = projects;
	if (projects.length === 0) return { kind: "ok", ids: [] };
	if (projects.length === 1 && only) return { kind: "ok", ids: [only.id] };
	if (deps.ask === undefined) return { kind: "missing" };
	for (let i = 0; i < ASK_LIMIT; i += 1) {
		const answer = await deps.ask(projectsQuestion(projects));
		if (answer === undefined) return { kind: "missing" };
		const found = projectIdsOf(projects, answer);
		if (found.kind === "ok") return found;
	}
	return { kind: "missing" };
}

// loginしたWorkspaceの同意を、選んだProjectで置き換える。他のWorkspaceの同意は変えない。
async function withConsent(
	homeDir: string,
	workspaceId: string,
	ids: readonly string[],
): Promise<Record<string, unknown>> {
	const settings = await readDeviceSettings(homeDir);
	const current =
		settings.kind === "ok" && isObject(settings.value.include_projects)
			? settings.value.include_projects
			: {};
	return { ...current, [workspaceId]: [...ids] };
}

// 求めた内容を書く。差分を示し、他のprocessが書き換えていれば今の内容から1回だけ求め直す。
async function writePlanned(
	first: LoginPlan,
	args: LoginArgs,
	deps: LoginDeps,
	issued: IssuedValues,
	recordedUrl: string,
	chosen: Chosen,
	save: Connected["save"],
): Promise<LoginPlan> {
	let planned = first;
	deps.stderr(`${diffLines(planned).join("\n")}\n`);
	await save?.();
	const forwarder =
		planned.codex === undefined
			? undefined
			: await prepareMaterial(deps.homeDir, deps, deps.now().getTime()).catch(
					() => stop("codexSaveFailed"),
				);
	// 差分の無いfileは書き直さない。利用者の整形もそのまま残す。
	// `config.json`を書く他のcommandと同じlockの中で、読んだ時からの変化を確かめて書く。
	const write = (current: LoginPlan) =>
		withDeviceSettingsLock(deps.homeDir, () =>
			writeAllOrNothing(
				current.files.filter((file) => file.changes.length > 0),
			),
		).then(
			(locked) =>
				locked === "busy" ? stop("deviceSettingsBusy") : ("written" as const),
			(error: unknown) => {
				if (error instanceof ChangedMeanwhile) return error;
				return stop(
					current.codex === undefined ? "saveFailed" : "codexSaveFailed",
				);
			},
		);
	let written = await write(planned);
	if (written instanceof ChangedMeanwhile) {
		planned = await plan(issued, recordedUrl, chosen, args, deps);
		deps.stderr(
			`${[LOGIN_MESSAGES.replanned, ...diffLines(planned)].join("\n")}\n`,
		);
		written = await write(planned);
	}
	if (written instanceof ChangedMeanwhile) {
		const { path } = written;
		stopWith(
			changedMeanwhileMessage(
				planned.files.find((file) => file.path === path)?.label ?? path,
			),
		);
	}
	// 退役した利用枠のstatusLineを修復した1行。書いた後に出す。
	if (planned.statusLineNotice !== undefined)
		deps.stdout(`${planned.statusLineNotice}\n`);
	if (planned.usageLimitsNotice !== undefined)
		deps.stdout(`${planned.usageLimitsNotice}\n`);
	// backupを写せずにstatusLineを残した場合は、次のloginで戻せるよう記録を残す。
	if (!planned.hasRetiredStatusLine)
		await removeRetiredUsageLimitsFiles(deps.homeDir);
	if (planned.codex !== undefined) {
		await ensureForwarderOnWindows(
			{
				env: deps.env,
				homeDir: deps.homeDir,
				platform: deps.platform,
				now: deps.now,
				sleep: deps.sleep,
				self: deps.forwardSelf,
				isUnsupported: async () => false,
			},
			"login",
		).catch(() => stop("codexSaveFailed"));
		if (forwarder?.replacedAuthority)
			deps.stdout(`${LOGIN_MESSAGES.forwarderAuthorityReplaced}\n`);
	}
	for (const line of userValueLines(planned)) deps.stdout(`${line}\n`);
	return planned;
}

// 利用者が別の値にしたため書かなかった、送信に要る値。何を書けば送れるかを示す。
const userValueLines = (plan: LoginPlan) =>
	plan.userValues.map((value) =>
		userValueMessage(value.file, value.key, value.expected),
	);

// correlation.md「CLI」の手順1と「実行環境」。保存先を選び、既存の項目を読む。
// previousWorkspaceIdはuser settingsの前回のloginのWorkspaceで、項目を列挙できないkernelのkeyringから読む。
async function openKeychain(
	deps: LoginDeps,
	previousWorkspaceId: string | undefined,
): Promise<LoginKeychain> {
	const store = await deps.keychain
		.openForLogin({
			previousWorkspaceId,
			onWaiting: (provider) => {
				deps.stderr(`${LOGIN_MESSAGES.waitingForSecretService}\n`);
				if (provider?.isKWallet)
					deps.stderr(`${kwalletUnlockHint(provider.walletLabel)}\n`);
			},
		})
		.catch(() => stop("keychainUnavailable"));
	return store ?? stopWith(keychainUnavailableMessage(deps.keychain));
}

// keychainの利用者用IngestKeyすべてのhashと、ApiTokenすべてのrefresh tokenのhash。
function revokeHashes({ items }: LoginKeychain): {
	keyHashes: string[];
	apiTokenHashes: string[];
} {
	const keyHashes = items
		.filter((item) => isIngestKeyAccount(item.account))
		.map((item) => sha256Hex(item.secret));
	if (keyHashes.length > MAX_REVOKE_HASHES) stop("tooManyKeys");
	const apiTokenHashes = items.flatMap((item) => {
		const workspaceId = apiTokenWorkspaceId(item.account);
		const token =
			workspaceId === undefined
				? undefined
				: parseStoredApiToken(item.secret, workspaceId);
		return token ? [sha256Hex(token.refreshToken)] : [];
	});
	if (apiTokenHashes.length > MAX_REVOKE_HASHES) stop("tooManyCredentials");
	return { keyHashes, apiTokenHashes };
}

async function logIn(
	authorizationEndpoint: URL,
	secrets: LoginSecrets,
	port: number,
	webOrigin: string,
	deps: LoginDeps,
): Promise<{ code: string; redirectUri: string; loopback: Loopback }> {
	const loopback = await deps
		.startLoopback({
			state: secrets.state,
			timeoutMs: deps.callbackTimeoutMs,
			port,
			webOrigin,
		})
		.catch(() => stopWith(listenFailedMessage(port)));
	const authorization = new URL(authorizationEndpoint);
	for (const [name, value] of Object.entries({
		response_type: "code",
		client_id: CLIENT_ID,
		redirect_uri: loopback.redirectUri,
		code_challenge: secrets.codeChallenge,
		code_challenge_method: "S256",
		state: secrets.state,
	}))
		authorization.searchParams.set(name, value);
	deps.stderr(
		`${LOGIN_MESSAGES.opening}\n${authorization.href}\n${LOGIN_MESSAGES.waiting}\n`,
	);
	if (!(await deps.openBrowser(authorization.href)))
		deps.stderr(`${LOGIN_MESSAGES.browserFailed}\n`);
	const callback = (await loopback.callback) ?? stop("timeout");
	try {
		return {
			code: codeOrStop(callback, secrets.state),
			redirectUri: loopback.redirectUri,
			loopback,
		};
	} catch (error) {
		loopback.finish({ status: callbackFailure(callback, secrets.state) });
		throw error;
	}
}

// stateを最初に照合し、一致しなければerrorの値によらずログインの失敗とする。
function callbackFailure(callback: Callback, state: string): CompletionStatus {
	if (callback.state !== state) return "failed";
	if (callback.error === "access_denied") return "denied";
	if (callback.error === "no_workspace") return "no_workspace";
	return "failed";
}

function codeOrStop(callback: Callback, state: string): string {
	if (callback.state !== state) return stop("loginFailed");
	if (callback.error === "access_denied") return stop("accessDenied");
	if (callback.error === "no_workspace") return stop("noWorkspace");
	if (callback.error || !callback.code) return stop("loginFailed");
	return callback.code;
}

function issuedOrStop(outcome: CredentialOutcome): Issued {
	switch (outcome.kind) {
		case "issued":
			return outcome.issued;
		case "invalid_grant":
			return stop("loginFailed");
		case "viewer":
			return stop("viewer");
		case "limit":
			return stop(
				outcome.role === "member" ? "limitMember" : "limitOwnerAdmin",
			);
		case "gate_unavailable":
			return stop("gateUnavailable");
		default:
			return stopWith(loginRequestFailedMessage(outcome));
	}
}

// correlation.md「CLI」の手順5。originを先に消し、途中で失敗しても前の接続先のoriginと新しいkeyやtokenの組を残さない。
async function saveCredentials(
	issued: Issued,
	connection: string,
	store: LoginKeychain,
): Promise<void> {
	await store.delete(ingestOriginAccount(issued.workspaceId));
	await store.delete(urlOriginAccount(issued.workspaceId));
	await store.set(ingestKeyAccount(issued.workspaceId), issued.ingestKey);
	await store.set(
		apiTokenAccount(issued.workspaceId),
		serializeApiToken(issued.apiToken),
	);
	await store.set(
		ingestOriginAccount(issued.workspaceId),
		new URL(issued.ingestEndpoint).origin,
	);
	await store.set(
		urlOriginAccount(issued.workspaceId),
		new URL(connection).origin,
	);
	// 読み出しはkernelのkeyringを先に選ぶため、Secret Serviceへ保存したら古いkernelのkeyringの項目を残さない。
	await store.deleteElsewhere(issued.workspaceId);
}

const isContentEnabled = (content: ContentSettings, sendContent: boolean) =>
	sendContent && (content.isPromptsStored || content.isModelAndToolsStored);

function contentNotice(content: ContentSettings, sendContent: boolean): string {
	if (isContentEnabled(content, sendContent))
		return contentEnabledMessage(content);
	return sendContent
		? LOGIN_MESSAGES.contentNotStored
		: LOGIN_MESSAGES.contentNotSent;
}
