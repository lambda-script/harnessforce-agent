import { isAbsolute } from "node:path";
import {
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
	type Destination,
	ingestBaseFrom,
	type KeyKind,
	postItem,
	type SendOutcome,
} from "@harnessforce/agent-core/ingest";
import { isIssueIdentifier } from "@harnessforce/agent-core/issue";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { isObject } from "@harnessforce/agent-core/object";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { sessionContext } from "@harnessforce/agent-core/session-context";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { resolveVcs } from "@harnessforce/agent-core/vcs";
import { isToken, type SessionRegistration } from "@harnessforce/semconv";
import {
	isSendingBlocked,
	readCliUpdateState,
	updateStatePath,
} from "../client-update.js";
import type { Keychain } from "../credentials/keychain.js";
import {
	resolveUserDestination,
	type UserDestination,
} from "../credentials/user-destination.js";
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
	// Codexのsystemの置き場所（agent-telemetry.md「構成の置き場所」）。構成の収集のmanagedの基点。
	codexManagedDir: string | undefined;
};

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
type Resolved = { destination?: Destination; warning?: string };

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

function resolveWithinLimit(deps: SessionStartDeps): Promise<UserDestination> {
	let timer: NodeJS.Timeout | undefined;
	const slow = new Promise<UserDestination>((resolve) => {
		timer = setTimeout(
			() => resolve({ kind: "skipped", reason: "keychain unreadable" }),
			KEYCHAIN_READ_TIMEOUT_MS,
		);
	});
	return Promise.race([
		resolveUserDestination({
			...deps,
			keychain: deps.keychain.withTimeout(KEYCHAIN_READ_TIMEOUT_MS),
		}).catch(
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
async function resolveWorkspaceDestination(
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

export async function resolveDestination(
	deps: SessionStartDeps,
): Promise<Resolved> {
	const workspace = await resolveWorkspaceDestination(deps);
	if (workspace) return workspace;
	const resolved = await resolveWithinLimit(deps);
	if (resolved.kind === "ok") return { destination: resolved.destination };
	if (resolved.kind === "none") {
		report(deps, "skipped (not configured)");
		return { warning: notConfiguredWarning("codex") };
	}
	// stderrの終端はcorrelation.md「hook」の共通の規則の文言とし、keychainを読めない場合もkeyが無いと書く。
	const detail =
		resolved.reason === "keychain unreadable"
			? "no ingest key"
			: resolved.reason;
	report(deps, `skipped (${detail})`);
	return { warning: SKIPPED_WARNINGS[resolved.reason] };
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
	return {
		agent: "codex",
		agent_session_id: sessionId,
		...vcs,
		...registrationSource(destination.keyKind, deps.env),
		started_at: deps.now().toISOString(),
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
	const { destination, warning } = await resolveDestination(deps);
	if (!destination) return { warning };
	const state = await codexRegistrationState(deps.hookTmpDir, input.sessionId);
	const [registration, snapshot] = await Promise.all([
		registerSession(input, destination, state, deps),
		sendSnapshot(input, destination, state, deps),
	]);
	// 401は登録とsnapshotのどちらで受けても同じ警告にする。登録の失敗の警告は登録の結果だけで決める。
	const outcome = snapshot?.kind === "unauthorized" ? snapshot : registration;
	return outcome ? { sent: { outcome, keyKind: destination.keyKind } } : {};
}

// correlation.md「hookの警告」の順: 401、clientの版が対応外、送信の設定と失敗の警告、clientの更新の期限、新しい版がある。
async function selectWarning(
	registered: Registered,
	deps: SessionStartDeps,
): Promise<string | undefined> {
	const { sent } = registered;
	if (sent?.outcome.kind === "unauthorized")
		return REVOKED_KEY_MESSAGES[sent.keyKind];
	const state = await readCliUpdateState(deps.homeDir, deps.client.version);
	if (state?.status === "unsupported") return updateLine("cli", state);
	const sending =
		registered.warning ??
		(sent?.outcome.kind === "failed" ? REGISTRATION_FAILED_WARNING : undefined);
	if (sending !== undefined) return sending;
	if (!state) return undefined;
	return noticeLine("cli", updateStatePath(deps.homeDir), state, {
		now: deps.now(),
		env: deps.env,
	});
}

// correlation.md「Codexのhook」。CodexのSessionStartのhookが起動する。どの失敗でもsessionを止めず、常にexit 0で終える。
export async function sessionStart(deps: SessionStartDeps): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	if (!input) return 0;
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
	const warning = registers ? await selectWarning(registered, deps) : undefined;
	// CodexはSessionStartのJSONの`systemMessage`をUIの警告として示す（agent-telemetry.md「hook、MCP」）。
	if (warning !== undefined) deps.stderr(`${warning}\n`);
	deps.stdout(
		`${JSON.stringify({
			...sessionContext(input.sessionId),
			...(warning === undefined ? {} : { systemMessage: warning }),
		})}\n`,
	);
	return 0;
}
