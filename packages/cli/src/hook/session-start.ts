import { isAbsolute } from "node:path";
import {
	CLI_UPDATE_STEP,
	type ClientIdentity,
	noticeLine,
	updateLine,
} from "@harnessforce/agent-core/client-update";
import {
	DESTINATION_MISMATCH_WARNING,
	INVALID_ENDPOINT_WARNING,
	keyMissingWarning,
	keyUnreadableWarning,
	notConfiguredWarning,
	REGISTRATION_FAILED_WARNING,
	REVOKED_KEY_MESSAGES,
} from "@harnessforce/agent-core/hook-warning";
import {
	type KeyedDestination as Destination,
	ingestBaseFrom,
	type KeyKind,
	postItem,
	type SendOutcome,
} from "@harnessforce/agent-core/ingest";
import { isIssueIdentifier } from "@harnessforce/agent-core/issue";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { vulnerableNodeLine } from "@harnessforce/agent-core/node-security";
import { isObject } from "@harnessforce/agent-core/object";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { mcpNotReadyLine } from "@harnessforce/agent-core/self-count-guard";
import {
	type SessionContextLevel,
	sessionContext,
} from "@harnessforce/agent-core/session-context";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { resolveVcs } from "@harnessforce/agent-core/vcs";
import {
	codexLocationStatePath,
	recordSessionStart,
} from "@harnessforce/agent-core/work-location";
import { isToken, type SessionRegistration } from "@harnessforce/semconv";
import type { AgentProcess } from "../allow/agent-process.js";
import { parseDeviceChoices } from "../allow/choices.js";
import { rejectCopy } from "../allow/copy.js";
import type { Decision } from "../allow/decide.js";
import {
	type AllowDeps,
	decideSessionStart,
	readSessionStartDecision,
} from "../allow/engine.js";
import {
	dueLegacyNotice,
	markLegacyNoticeShown,
} from "../allow/legacy-notice.js";
import { contextStatusLine, sessionStartLine } from "../allow/messages.js";
import {
	dueCodexMigrationNotice,
	markCodexMigrationNoticeShown,
} from "../allow/migrate-codex.js";
import type { SessionLink } from "../allow/records.js";
import { readSendConfiguration } from "../allow/send-configuration.js";
import {
	isSendingBlocked,
	readCliUpdateState,
	updateStatePath,
} from "../client-update.js";
import { readScopedSettings, sendContentOf } from "../config/scopes.js";
import type { Keychain } from "../credentials/keychain.js";
import {
	resolveUserDestination,
	type UserDestination,
} from "../credentials/user-destination.js";
import { codexHomeOf } from "../shared/codex-config.js";
import { localeOf } from "../shared/locale.js";
import { sendCodexConfigSnapshot } from "./codex-config-snapshot.js";
import {
	type CodexRegistrationState,
	codexRegistrationState,
	hasMark,
	putMark,
	saveRegistration,
} from "./codex-registration-state.js";

export type SessionStartDeps = {
	env: Env;
	homeDir: string;
	// Claude Codeのmanaged settingsのfileのdirectory。組織が配るWorkspace用のkeyと送信先を読む。
	managedDir: string;
	// 組織が配る`/etc/harnessforce/managed.json`の場所。読まない端末ではundefined。
	managedFile: string | undefined;
	now: () => Date;
	git: RunGit;
	fetch: Fetch;
	keychain: Keychain;
	readStdin: (maxBytes: number) => Promise<Buffer>;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	client: ClientIdentity;
	defaultUrl: string;
	// OSの一時directory。Codexのhookは`scratchpad_dir`を受け取らないため、登録の保存と印、作業位置の記録をここに置く。
	hookTmpDir: string;
	// このhookを起動したNode.jsの版。修正前の版なら、更新の案内の1行を示す。
	nodeVersion: string;
	// Codexのsystemの置き場所（agent-telemetry.md「構成の置き場所」）。構成の収集のmanagedの基点。
	codexManagedDir: string | undefined;
	sleep: (ms: number) => Promise<void>;
	// 自身を背景のprocessとして起動する（許可の写しの取得）。
	spawnBackground: (args: readonly string[]) => void;
	// hookの祖先のagentのprocess。特定できなければundefined。
	agentProcess: () => Promise<AgentProcess | undefined>;
	// HarnessforceのMCP serverが設定されているのに、ログインしていないか。読めない、設定が無い、ログイン済みならfalse。
	isMcpNotReady: () => Promise<boolean>;
};

// 判定の入力。CLIの版が対応外の間は、呼び出し側が送信を止めている。
export const allowDepsOf = (deps: SessionStartDeps): AllowDeps => ({
	...deps,
	now: () => deps.now().getTime(),
	isClientUnsupported: false,
});

// Codexが渡す入力は小さなJSONのobjectである。
export const MAX_INPUT_BYTES = 1024 * 1024;
// correlation.md「Codexのhook」: 登録を送るのはsourceが`startup`、`clear`、`fork`、または無いときだけ。forkは新しいthreadを
// 作り、session IDがそのthreadのIDになるため登録が要る。
const REGISTERING_SOURCES = new Set(["startup", "clear", "fork"]);
// correlation.md「Codex」: Codexのhookの上限時間は長く、ロックされたSecret Serviceの解錠の確認を待つと
// sessionの開始が止まるため、keychainの読み出しを打ち切り、keyが無いものとして扱う。
// 打ち切りは、keychainを読むuser settingsからの宛先の解決全体にかける。
const KEYCHAIN_READ_TIMEOUT_MS = 1_000;

type Input = { sessionId: string; cwd: string; source: string | undefined };

function parseInput(raw: string): Input | undefined {
	let fields: unknown;
	try {
		fields = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isObject(fields)) return undefined;
	const { session_id: sessionId, cwd, source } = fields;
	// 空のcwdで`git -C ""`を呼ぶと現在のdirectoryが対象になるため、絶対pathだけを受け付ける。
	if (
		typeof sessionId !== "string" ||
		!isToken(sessionId) ||
		typeof cwd !== "string" ||
		!isAbsolute(cwd)
	)
		return undefined;
	return {
		sessionId,
		cwd,
		source: typeof source === "string" ? source : undefined,
	};
}

const report = (deps: SessionStartDeps, detail: string) =>
	deps.stderr(`harnessforce: session registration ${detail}\n`);

// 送れない理由ごとのwarning（correlation.md「hookの警告」「送信の健全性」）。
// noticeは、許可していないrepositoryで送らない理由の1行。設定の不備ではないため、警告として扱わない。
type Resolved = {
	destination?: Destination;
	warning?: string;
	notice?: string;
	// 利用者用のkeyで送る場合の、判定で決めたWorkspace。
	workspaceId?: string;
	// config snapshotを送らない端末の選択（client-collection-control.md「構成によらない選択」）。
	omitsConfigSnapshot?: boolean;
	// 利用者用のkeyで送る場合の、sessionの判定。
	decision?: Decision;
};

// 判定するsession。`cwd`があれば、記録が無いときにその場で判定して記録する（sessionの開始）。
// 無ければ記録だけを読み、記録の無いsessionは送らない。
export type DestinationRequest = {
	sessionId: string;
	cwd?: string;
	// subagentの親のsession。判定の記録に残し、転送口がsubagentのrecordを親と同じ範囲として扱う。
	parentSessionId?: string;
};

const SKIPPED_WARNINGS: Record<
	Extract<UserDestination, { kind: "skipped" }>["reason"],
	string
> = {
	"not configured": notConfiguredWarning("codex"),
	"invalid endpoint": INVALID_ENDPOINT_WARNING,
	"no ingest key": keyMissingWarning("codex"),
	"keychain unreadable": keyUnreadableWarning("codex"),
	"destination not verified": DESTINATION_MISMATCH_WARNING.codex,
};

function resolveWithinLimit(
	deps: SessionStartDeps,
	workspaceId: string,
): Promise<UserDestination> {
	let timer: NodeJS.Timeout | undefined;
	const slow = new Promise<UserDestination>((resolve) => {
		timer = setTimeout(
			() => resolve({ kind: "skipped", reason: "keychain unreadable" }),
			KEYCHAIN_READ_TIMEOUT_MS,
		);
	});
	return Promise.race([
		resolveUserDestination(
			{
				...deps,
				keychain: deps.keychain.withTimeout(KEYCHAIN_READ_TIMEOUT_MS),
			},
			workspaceId,
		).catch(
			(): UserDestination => ({
				kind: "skipped",
				reason: "keychain unreadable",
			}),
		),
		slow,
	]).finally(() => clearTimeout(timer));
}

// correlation.md「hook」の共通の規則: Workspace用のkeyとその送信先は、managed settingsのfileからだけ読む。
// processの環境変数はrepositoryのsettingsが書けるためである。fileにkeyが無ければundefinedを返し、利用者用のkeyへ進む。
export async function resolveWorkspaceDestination(
	deps: SessionStartDeps,
): Promise<Resolved | undefined> {
	const managed = await readManagedEnv(deps.managedDir, [
		"HARNESSFORCE_INGEST_KEY",
		"HARNESSFORCE_ENDPOINT",
	]);
	const key = managed.HARNESSFORCE_INGEST_KEY;
	if (!key) return undefined;
	const endpoint = managed.HARNESSFORCE_ENDPOINT;
	const ingestBase = ingestBaseFrom(endpoint);
	if (ingestBase)
		return { destination: { ingestBase, key, keyKind: "workspace" } };
	report(deps, "skipped (invalid endpoint)");
	return {
		warning: endpoint
			? INVALID_ENDPOINT_WARNING
			: notConfiguredWarning("codex"),
	};
}

// 記録に残す結び付き。agentのprocessは、転送口が`conversation.id`を持たないrecordを振り分けるのに使う
// （client-collection-control.md「sessionへの振り分け」）。`CODEX_HOME`は、転送口がそのsessionのrecordに当てる本文の区分を
// 読むdirectoryである。転送口は1つのprocessで複数の`CODEX_HOME`のCodexから受けるため、起動した時の環境変数では決められない。
const linkOf = async (
	deps: SessionStartDeps,
	parentSessionId: string | undefined,
): Promise<SessionLink> => {
	const agentProcess = await deps.agentProcess().catch(() => undefined);
	return {
		...(agentProcess === undefined ? {} : { agentProcess }),
		...(parentSessionId === undefined ? {} : { parentSessionId }),
		codexHome: codexHomeOf(deps.env, deps.homeDir),
	};
};

const readDecision = async (
	deps: SessionStartDeps,
	{ sessionId, cwd, parentSessionId }: DestinationRequest,
): Promise<Decision | undefined> =>
	cwd === undefined
		? readSessionStartDecision(deps, { agent: "codex", sessionId })
		: decideSessionStart(allowDepsOf(deps), {
				agent: "codex",
				sessionId,
				cwd,
				link: await linkOf(deps, parentSessionId),
			});

/**
 * sessionの判定を記録する（「sessionへの振り分け」）。登録を送らないsession（再開など）と、CLIの版が対応外の間も記録し、
 * 転送口がrecordを決められるようにする。SessionStartとUserPromptSubmitのうち、最初に走ったものが記録する。
 */
export async function recordSessionDecision(
	deps: SessionStartDeps,
	request: { sessionId: string; cwd: string },
): Promise<void> {
	await readDecision(deps, request).catch(() => undefined);
}

/**
 * 送信先を決める。Workspace用のkeyを配った端末には判定を当てない。利用者用のkeyで送る端末は、sessionの判定が`send`の場合だけ、
 * 判定で決めたWorkspaceのkeyで送る（client-collection-control.md「hookの送信」）。
 */
export async function resolveDestination(
	deps: SessionStartDeps,
	request: DestinationRequest,
): Promise<Resolved> {
	const workspace = await resolveWorkspaceDestination(deps);
	if (workspace) return workspace;
	const decision = await readDecision(deps, request);
	if (!decision) return {};
	// 送信が未設定: login済みのWorkspaceも、Workspace用のkeyも無い。
	if (decision.result === "not_logged_in") {
		report(deps, "skipped (not configured)");
		return { warning: notConfiguredWarning("codex") };
	}
	const { workspaceId } = decision;
	if (decision.result !== "send" || workspaceId === undefined)
		// 選ばれていないagentのhookは、何も送らず何も示さない。
		return decision.result === "agent_not_selected"
			? {}
			: { notice: sessionStartLine(decision, localeOf(deps.env)) };
	const resolved = await resolveWithinLimit(deps, workspaceId);
	if (resolved.kind === "ok") {
		const choices = parseDeviceChoices(
			await readScopedSettings(deps.homeDir, "codex", deps.env),
		);
		return {
			destination: resolved.destination,
			workspaceId,
			omitsConfigSnapshot: choices.omitConfigAndUsage,
			decision,
		};
	}
	// stderrの終端はcorrelation.md「hook」の共通の規則の文言とし、keychainを読めない場合もkeyが無いと書く。
	const detail =
		resolved.reason === "keychain unreadable"
			? "no ingest key"
			: resolved.reason;
	report(deps, `skipped (${detail})`);
	return { warning: SKIPPED_WARNINGS[resolved.reason] };
}

const projectOf = (decision: Decision) =>
	decision.project?.id ?? decision.project?.key;

/**
 * subagentのthreadの送信先（correlation.md「Codexのhook」）。利用者用のkeyで送るのは、親のsessionの判定の記録が`send`で、
 * かつsubagentの`cwd`の判定が`send`で親と同じWorkspaceとProjectになる場合だけである。親の同意の範囲の外へ、
 * subagentの作業だけが送られないためである。
 */
export async function resolveSubagentDestination(
	deps: SessionStartDeps,
	request: {
		parentSessionId: string | undefined;
		agentId: string;
		cwd: string;
	},
): Promise<Resolved> {
	const workspace = await resolveWorkspaceDestination(deps);
	if (workspace) return workspace;
	const parent =
		request.parentSessionId === undefined
			? undefined
			: await readSessionStartDecision(deps, {
					agent: "codex",
					sessionId: request.parentSessionId,
				});
	if (parent?.result !== "send") return {};
	const resolved = await resolveDestination(deps, {
		sessionId: request.agentId,
		cwd: request.cwd,
		parentSessionId: request.parentSessionId,
	});
	const own = resolved.decision;
	const isSameScope =
		own !== undefined &&
		own.workspaceId === parent.workspaceId &&
		projectOf(own) === projectOf(parent);
	return isSameScope ? resolved : {};
}

// 利用者用のkeyの401: 本人による失効とMembershipの削除を区別できないため、そのWorkspaceの写しを消し、以後送らない
// （client-collection-control.md「写しの鮮度」）。
export async function forgetUnauthorized(
	deps: Pick<SessionStartDeps, "homeDir">,
	outcome: SendOutcome | undefined,
	workspaceId: string | undefined,
): Promise<void> {
	if (outcome?.kind === "unauthorized" && workspaceId !== undefined)
		await rejectCopy(deps.homeDir, workspaceId).catch(() => undefined);
}

// Workspace用のkeyではsource=cliを名乗らない（control-plane.md「認証の種類と信頼」）。
function registrationSource(
	keyKind: KeyKind,
	env: Env,
): Pick<SessionRegistration, "source" | "issue_identifier"> {
	const issue = env.HARNESSFORCE_ISSUE;
	return keyKind === "user" && issue && isIssueIdentifier(issue)
		? { source: "cli", issue_identifier: issue }
		: { source: "hook" };
}

/** 選んだ送信先で`cwd`から登録を作る。gitのrepositoryの外ではundefinedを返す。 */
export async function buildRegistration(
	sessionId: string,
	cwd: string,
	destination: Destination,
	deps: SessionStartDeps,
): Promise<SessionRegistration | undefined> {
	const vcs = await resolveVcs(cwd, deps.git);
	if (!vcs) return undefined;
	// Workspace用のkeyの端末は端末の選択の対象外で、送信の構成を名乗らない。
	const sendConfiguration =
		destination.keyKind === "user"
			? await readSendConfiguration(deps.homeDir, "codex", deps.env).catch(
					() => undefined,
				)
			: undefined;
	return {
		agent: "codex",
		agent_session_id: sessionId,
		...vcs,
		...registrationSource(destination.keyKind, deps.env),
		started_at: deps.now().toISOString(),
		...(sendConfiguration === undefined
			? {}
			: { send_configuration: sendConfiguration }),
	};
}

/** 登録を送り、2xxと401の結果を状態のdirectoryの印に残す（UserPromptSubmitのhookが再送を判断する）。 */
export async function sendRegistration(
	registration: SessionRegistration,
	destination: Destination,
	state: CodexRegistrationState | undefined,
	deps: SessionStartDeps,
): Promise<SendOutcome> {
	const outcome = await postItem(
		destination,
		"v1/sessions",
		registration,
		deps.fetch,
	);
	if (outcome.kind === "failed") report(deps, `failed (${outcome.reason})`);
	const mark =
		outcome.kind === "accepted"
			? state?.registered
			: outcome.kind === "unauthorized"
				? state?.unauthorized
				: undefined;
	if (mark) await putMark(mark).catch(() => {});
	return outcome;
}

// sentは送った結果と、401の文言を選ぶためのkeyの種類。
type Registered = {
	sent?: { outcome: SendOutcome; keyKind: KeyKind };
	warning?: string;
	notice?: string;
	// noticeが、1回だけ示す1行のどれか。示した場合だけ記録する。
	noticeKind?: "legacy" | "codex_migration";
};

async function registerSession(
	input: Input,
	destination: Destination,
	state: CodexRegistrationState | undefined,
	deps: SessionStartDeps,
): Promise<SendOutcome | undefined> {
	const registration = await buildRegistration(
		input.sessionId,
		input.cwd,
		destination,
		deps,
	);
	if (!registration) return undefined;
	// 送る前に保存し、送信が失敗またはtimeoutで終わっても、最初のpromptのhookが再送できるようにする。
	if (state) await saveRegistration(state, registration).catch(() => {});
	return sendRegistration(registration, destination, state, deps);
}

// 401を受けたsessionでは送らず、401を受けたら登録と同じ印を作る。
async function sendSnapshot(
	input: Input,
	destination: Destination,
	state: CodexRegistrationState | undefined,
	deps: SessionStartDeps,
): Promise<SendOutcome | undefined> {
	if (state && (await hasMark(state.unauthorized))) return undefined;
	const outcome = await sendCodexConfigSnapshot(
		input.sessionId,
		input.cwd,
		destination,
		deps,
	).catch((error) => {
		deps.stderr(
			`harnessforce: config snapshot failed (${error instanceof Error ? error.name : "unknown"})\n`,
		);
		return undefined;
	});
	if (outcome?.kind === "unauthorized" && state)
		await putMark(state.unauthorized).catch(() => {});
	return outcome;
}

async function register(
	input: Input,
	deps: SessionStartDeps,
): Promise<Registered> {
	const { destination, warning, notice, workspaceId, omitsConfigSnapshot } =
		await resolveDestination(deps, input);
	if (!destination) return { warning, notice };
	const state = await codexRegistrationState(deps.hookTmpDir, input.sessionId);
	const [registration, snapshot] = await Promise.all([
		registerSession(input, destination, state, deps),
		omitsConfigSnapshot
			? undefined
			: sendSnapshot(input, destination, state, deps),
	]);
	// 401は登録とsnapshotのどちらで受けても同じ警告にする。登録の失敗の警告は登録の結果だけで決める。
	const outcome = snapshot?.kind === "unauthorized" ? snapshot : registration;
	await forgetUnauthorized(deps, outcome, workspaceId);
	// この仕様より前の端末へ、sessionの開始の次の1回だけ選び直す手順を示す（client-collection-control.md「既存の端末の更新」）。
	const legacy =
		destination.keyKind === "user"
			? await dueLegacyNotice(deps.homeDir, "session_start").catch(
					() => undefined,
				)
			: undefined;
	return {
		...(outcome ? { sent: { outcome, keyKind: destination.keyKind } } : {}),
		...(legacy === undefined
			? {}
			: { notice: legacy, noticeKind: "legacy" as const }),
	};
}

// correlation.md「hookの警告」の順: 401、clientの版が対応外、送信の設定と失敗の警告、許可していないrepositoryで送らない理由、
// Node.jsが修正前の版、clientの更新の期限、新しい版がある。
async function selectWarning(
	registered: Registered,
	deps: SessionStartDeps,
): Promise<string | undefined> {
	const { sent } = registered;
	if (sent?.outcome.kind === "unauthorized")
		return REVOKED_KEY_MESSAGES[sent.keyKind];
	const state = await readCliUpdateState(deps.homeDir, deps.client.version);
	if (state?.status === "unsupported")
		return updateLine("cli", state, CLI_UPDATE_STEP);
	const sending =
		registered.warning ??
		(sent?.outcome.kind === "failed" ? REGISTRATION_FAILED_WARNING : undefined);
	if (sending !== undefined) return sending;
	if (registered.notice !== undefined) return registered.notice;
	const nodeLine = vulnerableNodeLine(deps.nodeVersion);
	if (nodeLine !== undefined) return nodeLine;
	if (!state) return undefined;
	return noticeLine("cli", updateStatePath(deps.homeDir), state, {
		step: CLI_UPDATE_STEP,
		now: deps.now(),
		env: deps.env,
	});
}

/**
 * client-collection-control.md「session contextの量」: 注入する量と、`minimal`の送信の状態の1行。Workspace用のkeyの端末は判定の
 * 対象外で、pluginのhookと同じく全文とする。送信の状態は、記録した開始時の判定から作る。
 */
type ContextChoice = { level: SessionContextLevel; statusLine?: string };

async function contextChoice(
	deps: SessionStartDeps,
	sessionId: string,
	// 送れていない（送信が止まっている、keyや送信先の警告がある）。送っているかのように示さない。
	isUnsent: boolean,
): Promise<ContextChoice> {
	const managed = await readManagedEnv(deps.managedDir, [
		"HARNESSFORCE_INGEST_KEY",
	]);
	if (managed.HARNESSFORCE_INGEST_KEY) return { level: "full" };
	const settings = await readScopedSettings(deps.homeDir, "codex", deps.env);
	const level = parseDeviceChoices(settings).sessionContext;
	if (level !== "minimal" || isUnsent) return { level };
	const decision = await readSessionStartDecision(deps, {
		agent: "codex",
		sessionId,
	});
	const statusLine =
		decision === undefined
			? undefined
			: contextStatusLine(decision, sendContentOf(settings));
	return { level, ...(statusLine === undefined ? {} : { statusLine }) };
}

async function recordCodexSessionStart(
	deps: SessionStartDeps,
	sessionId: string,
): Promise<void> {
	const statePath = await codexLocationStatePath(deps.hookTmpDir, sessionId);
	if (statePath) await recordSessionStart(statePath, deps.now());
}

// correlation.md「Codexのhook」。CodexのSessionStartのhookが起動する。どの失敗でもsessionを止めず、常にexit 0で終える。
export async function sessionStart(deps: SessionStartDeps): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	if (!input) return 0;
	// 接続の確認は、他の処理と並行して始める。
	const mcpNotReady = deps.isMcpNotReady().catch(() => false);
	// 最初に観測したworking treeのreflogを、sessionの開始から読む（session-scope.md「commit」）。
	await recordCodexSessionStart(deps, input.sessionId).catch(() => undefined);
	await recordSessionDecision(deps, input);
	const registers =
		input.source === undefined || REGISTERING_SOURCES.has(input.source);
	// CLIの版が対応外の間は登録を送らない（client-updates.md「送信の停止」）。
	const blocked = registers && (await isSendingBlocked(deps));
	const registered =
		registers && !blocked
			? await register(input, deps).catch((error): Registered => {
					report(
						deps,
						`failed (${error instanceof Error ? error.name : "unknown"})`,
					);
					return {};
				})
			: {};
	// Codexの`[otel]`を転送口へ置き換えた端末へ、そのことを次のsessionの開始で1行示す。送信先を読めない端末でも示す。
	// 選び直す手順はその次の回に譲る。
	const migration = registers
		? await dueCodexMigrationNotice(deps.env, deps.homeDir).catch(
				() => undefined,
			)
		: undefined;
	const noticed: Registered =
		migration === undefined
			? registered
			: { ...registered, notice: migration, noticeKind: "codex_migration" };
	const warning = registers ? await selectWarning(noticed, deps) : undefined;
	// CodexはSessionStartのJSONの`systemMessage`をUIの警告として示す（agent-telemetry.md「hook、MCP」）。
	if (warning !== undefined) deps.stderr(`${warning}\n`);
	const context = await contextChoice(
		deps,
		input.sessionId,
		blocked || registered.warning !== undefined,
	).catch((): ContextChoice => ({ level: "full" }));
	deps.stdout(
		`${JSON.stringify({
			...sessionContext(
				input.sessionId,
				context.level,
				context.statusLine,
				(await mcpNotReady) ? mcpNotReadyLine("codex") : undefined,
			),
			...(warning === undefined ? {} : { systemMessage: warning }),
		})}\n`,
	);
	// 1回だけ示す1行は、出力した後で、示した場合だけ記録する。より優先する警告に譲った場合は、次のsessionで示す。
	if (warning !== undefined && warning === noticed.notice) {
		if (noticed.noticeKind === "legacy")
			await markLegacyNoticeShown(deps.homeDir, "session_start").catch(
				() => undefined,
			);
		if (noticed.noticeKind === "codex_migration")
			await markCodexMigrationNoticeShown(deps.homeDir).catch(() => undefined);
	}
	return 0;
}
