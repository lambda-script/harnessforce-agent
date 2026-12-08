import type { FixedCliContext } from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { parseAllowedUrl, withoutExtras } from "@harnessforce/agent-core/url";
import { parseDeviceChoices } from "../allow/choices.js";
import { acceptCopies, writeCopy } from "../allow/copy.js";
import { loggedInWorkspaceIds } from "../allow/state.js";
import {
	readDeviceSettings,
	readSendContent,
	updateDeviceSettings,
} from "../config/device-settings.js";
import {
	parseStoredApiToken,
	serializeApiToken,
} from "../credentials/api-token.js";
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
import {
	DEVICE_DESTINATION_KEYS,
	LOGGED_IN_WORKSPACES_KEY,
	readDeviceDestinations,
	readSettingsEnv,
} from "../destinations.js";
import { FORWARD_PORT_KEY, forwardPortOf } from "../forward/config.js";
import { ensureForwarderOnWindows } from "../forward/helper.js";
import type { ForwardLaunch } from "../forward/launch.js";
import { chooseForwardPort } from "../forward/port.js";
import { forwardPaths, prepareMaterial } from "../forward/store.js";
import {
	codexConfigPath,
	mergeCodexConfig,
	readCodexConfig,
	writeCodexConfig,
} from "../shared/codex-config.js";
import {
	fixedCliContext,
	loginCommands,
	recognizers,
} from "../shared/fixed-cli.js";
import {
	type ContentSettings,
	contentEnv,
	hasManagedContentEnv,
	loginEnv,
	sha256Hex,
} from "../shared/login-settings.js";
import {
	CONFIG_MESSAGES,
	codexNotes,
	contentEnabledMessage,
	keychainUnavailableMessage,
	kwalletUnlockHint,
	LOGIN_MESSAGES,
	type LoginMessage,
	listenFailedMessage,
	nonDefaultConnectionMessage,
} from "../shared/messages.js";
import { discoverAuthorizationEndpoint } from "../shared/metadata.js";
import {
	hasWritableMarketplaces,
	mergeUserSettings,
	readUserSettings,
	userSettingsPath,
	withPluginAutoUpdate,
	writeUserSettings,
} from "../shared/settings.js";
import { isStop, runUntilStop, stopWith } from "../shared/stop.js";
import {
	type AgentVersionReader,
	codexTooOldLine,
	outdatedCodexVersion,
} from "../status/agent-versions.js";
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
	hasRetiredStatusLine,
	removeRetiredUsageLimitsFiles,
	repairRetiredStatusLine,
} from "./retired-statusline.js";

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
	// buildの入力で与えた既定の接続先（correlation.md「接続先」）。
	defaultUrl: string;
	callbackTimeoutMs: number;
	now: () => Date;
	// `harnessforce status`と同じ規則で`codex --version`を読む。
	agentVersion: AgentVersionReader;
	sleep: (ms: number) => Promise<void>;
	// 転送口を起動し直すための、自身の起動のcommand。
	forwardSelf: ForwardLaunch["self"];
	// `127.0.0.1`の番号を排他で取れるか。loginが受け口の番号を決めるのに使う。
	isPortFree: (port: number) => Promise<boolean>;
};

// `harnessforce login`の引数。portが無ければloopbackのcallback portの既定を使う。
export type LoginArgs = {
	url: string | undefined;
	port: number | undefined;
	// `--no-plugin-auto-update`。Claude Codeのpluginの自動更新を止める。
	noPluginAutoUpdate: boolean;
};

// apps/webがあらかじめ登録した固定のpublic client。
const CLIENT_ID = "harnessforce-cli";
// loopbackのcallback portの既定。一般的なHTTPのport（correlation.md「CLI」）。
const DEFAULT_PORT = 8080;
// POST /api/v1/cli/credentialsが受け付けるrevoke_key_hashesとrevoke_api_token_hashesの上限。
const MAX_REVOKE_HASHES = 100;

const stop = (message: LoginMessage): never =>
	stopWith(LOGIN_MESSAGES[message]);

export function login(args: LoginArgs, deps: LoginDeps): Promise<number> {
	return runUntilStop(async () => {
		const {
			accessToken,
			workspaceId,
			codexPath,
			connection,
			isKernelKeyring,
			isPluginAutoUpdateOn,
		} = await runLogin(args, deps);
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
			...(codexPath === undefined ? [] : [codexNotes(codexPath)]),
			...(oldCodex === undefined ? [] : [codexTooOldLine(oldCodex)]),
			// 一覧は、loginしたWorkspaceの許可の写しにもする。書けなくても、次のhookとhelperが取得し直す。
			await nextStepLine(
				new URL(connection),
				accessToken,
				deps.fetch,
				(repositories) =>
					writeCopy(
						deps.homeDir,
						workspaceId,
						repositories,
						deps.now().getTime(),
					).catch(() => undefined),
			),
		];
		deps.stdout(`${lines.join("\n")}\n`);
		return 0;
	}, deps.stderr);
}

// 発行したaccess token、書いたCodexの`config.toml`のpath、記録した接続先、keyをkernelのkeyringへ保存したかを返す。
// loopbackの応答は返し終えている。
async function runLogin(
	args: LoginArgs,
	deps: LoginDeps,
): Promise<{
	accessToken: string;
	workspaceId: string;
	// Codexを選んでいない端末は`config.toml`を書かず、undefined。
	codexPath: string | undefined;
	connection: string;
	isKernelKeyring: boolean;
	isPluginAutoUpdateOn: boolean;
}> {
	const port = args.port ?? DEFAULT_PORT;
	const base =
		parseAllowedUrl(args.url ?? deps.defaultUrl) ?? stop("invalidUrl");
	// settingsへは送信先と同じくscheme、host、port、pathだけを書き、userinfoを残さない。
	const recordedUrl = withoutExtras(base);
	const settingsPath = userSettingsPath(deps.env, deps.homeDir);
	// keyを保存する前に、形の版を持つ`config.json`を書く。新しく導入した端末が途中で止まっても、この仕様より前の端末と
	// 判定されないためである（client-collection-control.md「loginが聞くこと、書くもの」）。
	if ((await updateDeviceSettings(deps.homeDir, (current) => current)) !== "ok")
		stop("deviceSettingsUnwritable");
	// agentの設定は、対象のagentに選ばれたagentの分だけ書く。
	const { agents } = parseDeviceChoices(await readDeviceSettings(deps.homeDir));
	// 前回のloginのWorkspaceは`config.json`が正で、この鍵を書かない前の版の端末だけuser settingsから読む。
	const previousWorkspaceId =
		(await readDeviceDestinations(deps.homeDir)).HARNESSFORCE_WORKSPACE_ID ??
		(await readSettingsEnv(settingsPath)).HARNESSFORCE_WORKSPACE_ID;
	const store = await openKeychain(deps, previousWorkspaceId);
	const revoke = revokeHashes(store);
	// 発行した後に保存で失敗し、再実行のたびにkeyを入れ替えることを避けるため、ログインの前に確かめる。
	if (agents.has("claude_code")) {
		const settings = await readUserSettings(settingsPath);
		if (
			settings.kind === "invalid" ||
			!hasWritableMarketplaces(settings.settings)
		)
			stop("settingsUnreadable");
	}
	// correlation.md「端末の本文の送信の設定」: 読めない設定は、送らない指示を読み損ねて送らないよう`off`とする。
	const sendContentSetting = await readSendContent(deps.homeDir);
	const sendContent = sendContentSetting === true;
	const authorizationEndpoint =
		(await discoverAuthorizationEndpoint(base, deps.fetch)) ?? stop("network");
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
		const saved = await save(
			issued,
			recordedUrl,
			settingsPath,
			{
				sendContent,
				noPluginAutoUpdate: args.noPluginAutoUpdate,
				writesClaudeCode: agents.has("claude_code"),
			},
			store,
			deps,
		).catch((error: unknown) => {
			if (isStop(error)) throw error;
			return stop("saveFailed");
		});
		// user settingsは書き換わっているため、後でCodexの設定だけが失敗しても修復の行を出し、退役した利用枠のfileを消す。
		// 行を出さないと、次のloginはstatusLineを修復の対象と見なさず、利用者が修復を知る機会が無くなる。
		if (saved.statusLineNotice !== undefined)
			deps.stdout(`${saved.statusLineNotice}\n`);
		// backupを写せずにstatusLineを残した場合は、次のloginで戻せるよう記録を残す。
		if (!saved.hasRetiredStatusLine)
			await removeRetiredUsageLimitsFiles(deps.homeDir);
		const codexPath = agents.has("codex")
			? codexConfigPath(deps.env, deps.homeDir)
			: undefined;
		if (codexPath !== undefined) {
			const forwarder = await saveCodexConfig(
				issued,
				recordedUrl,
				codexPath,
				sendContent,
				fixedCliContext(deps),
				deps,
			).catch(() => stop("codexSaveFailed"));
			if (forwarder.replacedAuthority)
				deps.stdout(`${LOGIN_MESSAGES.forwarderAuthorityReplaced}\n`);
		}
		completion = "connected";
		loopback.finish({ status: completion, workspaceId: issued.workspaceId });
		if (sendContentSetting === "unreadable")
			deps.stdout(`${LOGIN_MESSAGES.deviceSettingsUnreadable}\n`);
		// 発行と保存は済んでいるため、Workspaceが本文を保存しないことを失敗とせず、設定の場所を示す。
		deps.stdout(`${contentNotice(issued.content, sendContent)}\n`);
		// 止め方の文の通りに操作しても、managed settingsの値が優先されて止まらないことを続けて示す。
		if (
			isContentEnabled(issued.content, sendContent) &&
			(await hasManagedContentEnv(deps.managedDir))
		)
			deps.stdout(`${CONFIG_MESSAGES.managed}\n`);
		return {
			accessToken: issued.apiToken.accessToken,
			workspaceId: issued.workspaceId,
			codexPath,
			connection: recordedUrl,
			isKernelKeyring: store.isKernelKeyring,
			isPluginAutoUpdateOn: saved.isPluginAutoUpdateOn,
		};
	} finally {
		loopback.finish({ status: completion });
	}
}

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
		case "unexpected":
			return stop("network");
	}
}

// 除外は「この端末から出さない」として、login済みのすべてのWorkspaceに書かれる。後からloginしたWorkspaceにも同じ除外を付ける。
// 付けなければ、除外したrepositoryを、新しくloginしたWorkspaceが割り当てていると送る。形の読めない除外には触れない
// （判定は、読めない除外をすべてのrepositoryの除外として読む）。
function withExclusionsOfOtherWorkspaces(
	device: Readonly<Record<string, unknown>>,
	workspaceId: string,
): { exclude_repositories?: Record<string, unknown> } {
	const excluded = device.exclude_repositories;
	if (!isObject(excluded)) return {};
	const lists = Object.values(excluded);
	if (!lists.every(Array.isArray)) return {};
	const names = lists.flat().filter((name) => typeof name === "string");
	if (names.length === 0) return {};
	return {
		exclude_repositories: { ...excluded, [workspaceId]: [...new Set(names)] },
	};
}

// correlation.md「CLI」の手順5と6。どちらかが失敗したら保存の失敗とする。
// originを先に消し、途中で失敗しても前の接続先のoriginと新しいkeyやtokenの組を残さない。
// pluginの自動更新が有効になったかと、退役した利用枠のstatusLineの修復の結果を返す。
async function save(
	issued: Issued,
	connection: string,
	settingsPath: string,
	args: {
		sendContent: boolean;
		noPluginAutoUpdate: boolean;
		writesClaudeCode: boolean;
	},
	store: LoginKeychain,
	deps: Pick<LoginDeps, "homeDir" | "now" | "platform" | "env">,
): Promise<{
	isPluginAutoUpdateOn: boolean;
	statusLineNotice: string | undefined;
	hasRetiredStatusLine: boolean;
}> {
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
	// これまでにloginしたWorkspace。一覧を書く前のloginの分（写し、直近のlogin）は、`workspace_id`を上書きする前に一覧へ移す。
	const loggedIn = await loggedInWorkspaceIds(deps.env, deps.homeDir);
	// 接続先と送信先、loginしたWorkspaceは、対象のagentによらず`config.json`へ書く（correlation.md「CLIの宛先の決め方」）。
	const written = await updateDeviceSettings(deps.homeDir, (device) => ({
		...device,
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_URL]: connection,
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT]: issued.ingestEndpoint,
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_WORKSPACE_ID]: issued.workspaceId,
		...withExclusionsOfOtherWorkspaces(device, issued.workspaceId),
		[LOGGED_IN_WORKSPACES_KEY]: [
			...new Set([...loggedIn, issued.workspaceId]),
		].sort(),
	}));
	if (written !== "ok") return stop("saveFailed");
	if (!args.writesClaudeCode)
		return {
			isPluginAutoUpdateOn: false,
			statusLineNotice: undefined,
			hasRetiredStatusLine: true,
		};
	const current = await readUserSettings(settingsPath);
	if (current.kind === "invalid" || !hasWritableMarketplaces(current.settings))
		return stop("saveFailed");
	const env: Record<string, string> = {
		...loginEnv({
			connection,
			ingestEndpoint: issued.ingestEndpoint,
			workspaceId: issued.workspaceId,
		}),
		...contentEnv(issued.content, args.sendContent),
	};
	const repair = await repairRetiredStatusLine(
		current.settings,
		settingsPath,
		deps.homeDir,
		deps.now(),
	);
	const { otelHeadersHelper } = await loginCommands(fixedCliContext(deps));
	const { settings, isOn } = withPluginAutoUpdate(
		mergeUserSettings(repair.settings, env, otelHeadersHelper),
		args.noPluginAutoUpdate,
	);
	await writeUserSettings(settingsPath, settings);
	return {
		isPluginAutoUpdateOn: isOn,
		statusLineNotice: repair.notice,
		hasRetiredStatusLine: hasRetiredStatusLine(settings),
	};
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

// correlation.md「Codex」: keyもApiTokenも書かず、keyは転送口がkeychainから読む。転送口の置き場所を作り、受け口の番号を
// `config.json`へ記録し、`[otel]`を転送口へ向ける。Windowsでは、書いた直後に転送口を起動する（OSへの登録は作らない）。
async function saveCodexConfig(
	issued: Issued,
	connection: string,
	path: string,
	sendContent: boolean,
	context: FixedCliContext,
	deps: LoginDeps,
): Promise<{ replacedAuthority: boolean }> {
	const { codexHeads, codexHeadersHelper } = await loginCommands(context);
	const previousForwardPort = forwardPortOf(
		await readDeviceSettings(deps.homeDir),
	);
	const port = await chooseForwardPort(deps.env, deps.homeDir, deps.isPortFree);
	if (port === undefined) throw new Error("no free port");
	const prepared = await prepareMaterial(
		deps.homeDir,
		deps,
		deps.now().getTime(),
	);
	const merged = mergeCodexConfig(await readCodexConfig(path), {
		heads: codexHeads,
		headersHelper: codexHeadersHelper,
		isOurHead: recognizers(context).isOurHead,
		connection,
		ingestEndpoint: issued.ingestEndpoint,
		logUserPrompt: sendContent && issued.content.isPromptsStored,
		logAgentResponses: sendContent && issued.content.isModelAndToolsStored,
		forward: { port, caCertPath: forwardPaths(deps.homeDir).caCert },
		previousForwardPort,
	});
	if (
		(await updateDeviceSettings(deps.homeDir, (device) => ({
			...device,
			[FORWARD_PORT_KEY]: port,
		}))) !== "ok"
	)
		throw new Error("config.json");
	await writeCodexConfig(path, merged);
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
	);
	return prepared;
}
