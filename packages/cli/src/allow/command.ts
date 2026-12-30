import { basename, isAbsolute, join } from "node:path";
import type { Env } from "@harnessforce/agent-core/types";
import { readScopedSettings, sendContentOf } from "../config/scopes.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";
import { resolveIssue } from "../run/issues.js";
import { localeOf } from "../shared/locale.js";
import { printable } from "../shared/terminal.js";
import {
	parseDeviceChoices,
	SESSION_AGENTS,
	type SessionAgent,
} from "./choices.js";
import { allowDir, rejectCopy } from "./copy.js";
import type { Decision } from "./decide.js";
import { deliverWork } from "./deliver.js";
import {
	type AllowDeps,
	allowedLocations,
	decideHere,
	decideSessionStart,
	readSessionStartDecision,
	reapplyHeld,
	reapplyHeldSilently,
	releaseHeldSilently,
} from "./engine.js";
import { dueLegacyNotice, markLegacyNoticeShown } from "./legacy-notice.js";
import {
	contextStatusLine,
	decisionJson,
	explain,
	sessionStartLine,
} from "./messages.js";
import { readBaseOf, refreshAllCopies } from "./refresh.js";
import { readSendConfiguration } from "./send-configuration.js";
import { readUserKey } from "./user-key.js";

// correlation.md「CLI」の終了コード。判定のcommandは、許可しないことを、keyが無い場合（3）、送信先を確かめられない場合（4）、
// 送信の停止（5）と区別できる専用の終了コードで返す。hookはこの終了コードを警告にしない。
export const EXIT_NOT_ALLOWED = 6;
export const EXIT_KEY_MISSING = 3;
export const EXIT_WITHHELD = 4;
const EXIT_FAILED = 1;

// 送信先の値はrepositoryが書いたものでありうるため、含めない。
export const WITHHELD_LINE =
	"harnessforce: user key withheld (destination not verified)\n";

type Output = {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

export type AllowCommandDeps = AllowDeps &
	Output & {
		// commandを実行したdirectory。
		cwd: string;
	};

// --- harnessforce check ---

export type CheckArgs = { json: boolean; issue: string | undefined };

export function parseCheckArgs(
	args: readonly string[],
): CheckArgs | { error: string } {
	let json = false;
	let issue: string | undefined;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--json") {
			if (json) return { error: `"${arg}" was given more than once` };
			json = true;
			continue;
		}
		if (arg === "--issue") {
			if (issue !== undefined)
				return { error: `"${arg}" was given more than once` };
			const value = args[i + 1];
			if (value === undefined)
				return { error: '"--issue" needs an Issue identifier' };
			issue = value;
			i += 1;
			continue;
		}
		return {
			error: arg.startsWith("-")
				? `unknown option "${arg}"`
				: `unexpected argument "${arg}"`,
		};
	}
	return { json, issue };
}

// session registrationの`issue_identifier`の制約（空白を含まない1〜300文字）。
const ISSUE_IDENTIFIER = /^\S{1,300}$/;

export type IssueCheck =
	| { kind: "decided"; decision: Decision }
	// Issueを解決できなかった（通信の失敗、loginの期限切れ）。判定の結果ではない。
	| { kind: "unresolved"; message: string };

/**
 * client-collection-control.md「Issueを指した送信」: `send`の判定に加えてIssueを解決し、IssueのProjectとrepositoryのProjectを比べる。
 * Issueの解決にだけserverへ問い合わせる。`harnessforce run --issue`も同じ関数を使う。
 */
export async function checkIssue(
	deps: AllowDeps,
	decision: Decision,
	identifier: string,
): Promise<IssueCheck> {
	const { workspaceId } = decision;
	if (decision.result !== "send" || workspaceId === undefined)
		return { kind: "decided", decision };
	const unresolved = (message: string): IssueCheck => ({
		kind: "unresolved",
		message,
	});
	if (!ISSUE_IDENTIFIER.test(identifier))
		return unresolved("The Issue identifier is invalid");
	const readBase = await readBaseOf(workspaceId, deps).catch(() => undefined);
	if (!readBase) return unresolved(ISSUE_MESSAGES.notLoggedIn);
	const outcome = await createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
		readBase,
		fetch: deps.fetch,
		now: deps.now,
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	}).withToken(
		(accessToken) =>
			resolveIssue(readBase, identifier, accessToken, deps.fetch),
		(resolution) => resolution.kind === "unauthorized",
	);
	if (outcome.kind === "missing") return unresolved(ISSUE_MESSAGES.notLoggedIn);
	if (outcome.kind === "expired") return unresolved(ISSUE_MESSAGES.expired);
	const resolution = outcome.value;
	if (resolution.kind === "candidates")
		return {
			kind: "decided",
			decision: { ...decision, result: "issue_not_found" },
		};
	if (resolution.kind !== "resolved") return unresolved(ISSUE_MESSAGES.failed);
	const issueProject = resolution.projectKey;
	const repositoryProject = decision.project?.key;
	// Projectの欄を返さないserverの一覧では、repositoryのProjectが分からず、比べられない。
	const isMismatch =
		issueProject !== undefined &&
		repositoryProject !== undefined &&
		issueProject !== repositoryProject;
	return {
		kind: "decided",
		decision: isMismatch
			? {
					...decision,
					result: "issue_project_mismatch",
					issueProjectKey: issueProject,
				}
			: decision,
	};
}

export const ISSUE_MESSAGES = {
	notLoggedIn:
		"Could not resolve the Issue because you are not logged in to Harnessforce. Run `harnessforce login`",
	expired:
		"Could not resolve the Issue because your login has expired. Run `harnessforce login`",
	failed: "Could not resolve the Issue. Check the connection and try again",
} as const;

// `harnessforce check [--json] [--issue <ID>]`。`send`なら0、送らない結果なら専用の終了コードで終わる。
export async function checkCommand(
	args: CheckArgs,
	deps: AllowCommandDeps,
): Promise<number> {
	const here = await decideHere(deps, deps.cwd);
	const checked: IssueCheck =
		args.issue === undefined
			? { kind: "decided", decision: here }
			: await checkIssue(deps, here, args.issue);
	if (checked.kind === "unresolved") {
		deps.stderr(`${checked.message}\n`);
		return EXIT_FAILED;
	}
	const { decision } = checked;
	if (args.json) deps.stdout(`${JSON.stringify(decisionJson(decision))}\n`);
	else deps.stdout(checkText(decision));
	return decision.result === "send" ? 0 : EXIT_NOT_ALLOWED;
}

function checkText(decision: Decision): string {
	const { reason, nextCommand } = explain(decision);
	const lines = [
		`${decision.result}: ${reason}`,
		...(decision.repository
			? [`Repository: ${printable(decision.repository)}`]
			: []),
		...(decision.workspaceId
			? [`Workspace: ${printable(decision.workspaceId)}`]
			: []),
		...(nextCommand ? [`Next: ${nextCommand}`] : []),
	];
	return `${lines.join("\n")}\n`;
}

// --- harnessforce allow（hookが送る前に呼ぶ判定） ---

export type AllowArgs =
	| { kind: "refresh" }
	| {
			kind: "session-start";
			agent: SessionAgent;
			sessionId: string;
			cwd: string;
	  }
	| {
			kind: "session";
			agent: SessionAgent;
			sessionId: string;
			repositories: string[];
	  }
	// hookが、このsessionの送信でingestから401を受けたことを渡す。
	| { kind: "unauthorized"; agent: SessionAgent; sessionId: string }
	// pluginが、sessionの開始で返した選び直す手順の1行を、利用者へ示したことを渡す。
	| { kind: "notice-shown"; agent: SessionAgent; sessionId: string }
	// pluginの`Stop`が、作業位置とcommitの記録のfileを渡し、送らせる（session-scope.md「作業の証拠」）。
	| { kind: "work"; agent: SessionAgent; sessionId: string; statePath: string };

const isAgent = (value: string | undefined): value is SessionAgent =>
	(SESSION_AGENTS as readonly string[]).includes(value ?? "");

export function parseAllowArgs(
	args: readonly string[],
): AllowArgs | { error: string } {
	if (args.length === 1 && args[0] === "--refresh") return { kind: "refresh" };
	// `--session-start`が無い呼び出しは、sessionの後のhookが開始時の記録を読む呼び出しである。
	let starts = false;
	let isUnauthorized = false;
	let isNoticeShown = false;
	const values: Record<string, string> = {};
	const repositories: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--session-start") {
			if (starts) return { error: `"${arg}" was given more than once` };
			starts = true;
			continue;
		}
		if (arg === "--unauthorized") {
			if (isUnauthorized) return { error: `"${arg}" was given more than once` };
			isUnauthorized = true;
			continue;
		}
		if (arg === "--notice-shown") {
			if (isNoticeShown) return { error: `"${arg}" was given more than once` };
			isNoticeShown = true;
			continue;
		}
		if (
			arg !== "--agent" &&
			arg !== "--session-id" &&
			arg !== "--cwd" &&
			arg !== "--repository" &&
			arg !== "--work-state"
		)
			return { error: `unexpected argument "${arg}"` };
		const value = args[i + 1];
		if (value === undefined) return { error: `"${arg}" needs a value` };
		i += 1;
		if (arg === "--repository") repositories.push(value);
		else if (values[arg] !== undefined)
			return { error: `"${arg}" was given more than once` };
		else values[arg] = value;
	}
	const agent = values["--agent"];
	const sessionId = values["--session-id"];
	const cwd = values["--cwd"];
	if (!isAgent(agent)) return { error: 'missing or unknown "--agent"' };
	if (!sessionId) return { error: 'missing "--session-id"' };
	const statePath = values["--work-state"];
	if (statePath !== undefined) {
		if (
			isNoticeShown ||
			isUnauthorized ||
			starts ||
			cwd !== undefined ||
			repositories.length > 0
		)
			return {
				error:
					'"--work-state" takes only "--agent", "--session-id" and the file',
			};
		return { kind: "work", agent, sessionId, statePath };
	}
	if (isNoticeShown) {
		if (
			isUnauthorized ||
			starts ||
			cwd !== undefined ||
			repositories.length > 0
		)
			return {
				error: '"--notice-shown" takes only "--agent" and "--session-id"',
			};
		return { kind: "notice-shown", agent, sessionId };
	}
	if (isUnauthorized) {
		if (starts || cwd !== undefined || repositories.length > 0)
			return {
				error: '"--unauthorized" takes only "--agent" and "--session-id"',
			};
		return { kind: "unauthorized", agent, sessionId };
	}
	if (!starts) {
		if (cwd !== undefined) return { error: 'unexpected argument "--cwd"' };
		return { kind: "session", agent, sessionId, repositories };
	}
	if (!cwd) return { error: 'missing "--cwd"' };
	if (repositories.length > 0)
		return { error: 'unexpected argument "--repository"' };
	return { kind: "session-start", agent, sessionId, cwd };
}

// pluginの記録のfileの名前（correlation.md「記録のfile」）。他のfileを読み書きさせない。
const isWorkStatePath = (path: string, sessionId: string) =>
	isAbsolute(path) && basename(path) === `locations-${sessionId}.json`;

/**
 * pluginの`Stop`の送信。repositoryごとの判定のWorkspaceへ、そのWorkspaceのkeyで送る。結果は`result`で返し、終了コードは0とする。
 * `unauthorized`は帰属先のWorkspaceから401を受けたことを、`failed`は送れなかったWorkspaceがあったことを示す。
 */
async function deliverCommand(
	args: Extract<AllowArgs, { kind: "work" }>,
	deps: AllowCommandDeps,
): Promise<number> {
	if (!isWorkStatePath(args.statePath, args.sessionId)) {
		deps.stderr('"--work-state" must name the locations file of the session\n');
		return EXIT_FAILED;
	}
	const delivered = await deliverWork(deps, args, args.statePath);
	const result =
		delivered.kind === "unchanged"
			? "unchanged"
			: delivered.isUnauthorized
				? "unauthorized"
				: delivered.failed.length > 0
					? "failed"
					: "sent";
	deps.stdout(`${JSON.stringify({ result })}\n`);
	return 0;
}

// hookが自身の版を渡す環境変数（client-collection-control.md「hookの送信」）。
const PLUGIN_VERSION_ENV = "HARNESSFORCE_PLUGIN_VERSION";
const VERSION_SHAPE = /^[0-9A-Za-z.+-]{1,64}$/;
const pluginVersionPath = (homeDir: string) =>
	join(allowDir(homeDir), "plugin-version.json");

// `harnessforce status`が示す、最後にhookを実行したpluginの版。
export async function readPluginVersion(
	homeDir: string,
): Promise<string | undefined> {
	const value = await readJsonFile(pluginVersionPath(homeDir));
	const version = (value as { version?: unknown } | undefined)?.version;
	return typeof version === "string" && VERSION_SHAPE.test(version)
		? version
		: undefined;
}

export type RecordedPlugin =
	| { kind: "version"; version: string }
	// 版を渡さないplugin（0.9.0まで）のhookが、最後にCLIを起動した。
	| { kind: "no-version" };

export async function readRecordedPlugin(
	homeDir: string,
): Promise<RecordedPlugin | undefined> {
	const value = await readJsonFile(pluginVersionPath(homeDir));
	if ((value as { version?: unknown } | undefined)?.version === null)
		return { kind: "no-version" };
	const version = await readPluginVersion(homeDir);
	return version === undefined ? undefined : { kind: "version", version };
}

/**
 * client-collection-control.md「版の組み合わせ」の古いplugin × 新しいCLI: 版を渡さないpluginのhookは、keyを
 * `HARNESSFORCE_NO_MIGRATE`付きの`harnessforce otel-headers`で得る。新しいhookは`otel-headers`を呼ばず、Claude Codeの
 * `otelHeadersHelper`はこの変数を付けないため、この呼び出しを古いpluginが動いた記録にする。
 */
export async function recordPluginWithoutVersion(
	env: Env,
	homeDir: string,
): Promise<void> {
	if (!env.HARNESSFORCE_NO_MIGRATE || env[PLUGIN_VERSION_ENV]) return;
	if ((await readRecordedPlugin(homeDir))?.kind === "no-version") return;
	await ensureDir(allowDir(homeDir));
	await writeJsonFile(pluginVersionPath(homeDir), { version: null });
}

async function recordPluginVersion(deps: AllowCommandDeps): Promise<void> {
	const version = deps.env[PLUGIN_VERSION_ENV];
	if (!version || !VERSION_SHAPE.test(version)) return;
	if ((await readPluginVersion(deps.homeDir)) === version) return;
	await ensureDir(allowDir(deps.homeDir));
	await writeJsonFile(pluginVersionPath(deps.homeDir), { version });
}

// hookが注入するcontextの量と、`minimal`の送信の状態の1行（client-collection-control.md「session contextの量」）。
async function contextFields(
	decision: Decision,
	deps: { homeDir: string; env: Env },
	agent: SessionAgent,
): Promise<{ session_context: string; status_line?: string }> {
	const settings = await readScopedSettings(deps.homeDir, agent, deps.env);
	const level = parseDeviceChoices(settings).sessionContext;
	if (level !== "minimal") return { session_context: level };
	const line = contextStatusLine(decision, sendContentOf(settings));
	return {
		session_context: level,
		...(line === undefined ? {} : { status_line: line }),
	};
}

// 許可しない結果。SessionStartのhookは`message`を1行で示し、警告にはしない。選ばれていないagentには何も示さない。
function refuse(
	decision: Decision | undefined,
	deps: Output & { env: Env },
	context: Awaited<ReturnType<typeof contextFields>> | undefined = undefined,
): number {
	const isSilent =
		decision === undefined ||
		decision.result === "agent_not_selected" ||
		decision.result === "not_logged_in";
	const message = isSilent
		? undefined
		: sessionStartLine(decision, localeOf(deps.env));
	deps.stdout(
		`${JSON.stringify({
			result: decision?.result ?? null,
			...(message === undefined ? {} : { message }),
			...context,
		})}\n`,
	);
	// login済みのWorkspaceが無い端末は、keyが無い端末と同じ終了コードにする。hookが「送信が未設定」の警告を選ぶためである。
	return decision?.result === "not_logged_in"
		? EXIT_KEY_MISSING
		: EXIT_NOT_ALLOWED;
}

// 許可した結果。決めたWorkspaceの利用者用IngestKeyを、固定した送信先へだけ出す。
async function permit(
	decision: Decision,
	repositories: readonly string[],
	deps: AllowCommandDeps,
	agent: SessionAgent,
	isSessionStart = false,
): Promise<number> {
	const workspaceId = decision.workspaceId as string;
	const key = await readUserKey(deps.env, deps.keychain, workspaceId);
	if (key.kind === "missing") return EXIT_KEY_MISSING;
	if (key.kind === "failed") return EXIT_FAILED;
	if (key.kind === "withheld") {
		deps.stderr(WITHHELD_LINE);
		return EXIT_WITHHELD;
	}
	const choices = parseDeviceChoices(
		await readScopedSettings(deps.homeDir, agent, deps.env),
	);
	// sessionの開始では、registrationに載せる送信の構成と、この仕様より前の端末へ1回だけ示す1行を返す。
	// 返しただけでは記録しない。pluginが示した後に`--notice-shown`で渡す。1行を読まない版のpluginでは消費されない。
	const notice = isSessionStart
		? await dueLegacyNotice(deps.homeDir, "session_start").catch(
				() => undefined,
			)
		: undefined;
	deps.stdout(
		`${JSON.stringify({
			result: "send",
			authorization: `Bearer ${key.key}`,
			workspace_id: workspaceId,
			omit_config_and_usage: choices.omitConfigAndUsage,
			repositories,
			...(isSessionStart
				? {
						send_configuration: await readSendConfiguration(
							deps.homeDir,
							agent,
							deps.env,
						),
					}
				: {}),
			...(await contextFields(decision, deps, agent)),
			...(notice === undefined ? {} : { notice }),
		})}\n`,
	);
	return 0;
}

export async function allowCommand(
	args: AllowArgs,
	deps: AllowCommandDeps,
): Promise<number> {
	if (args.kind === "refresh") {
		await refreshAllCopies(deps);
		await reapplyHeld(deps).catch(() => undefined);
		return 0;
	}
	await recordPluginVersion(deps).catch(() => undefined);
	if (args.kind === "notice-shown") {
		await markLegacyNoticeShown(deps.homeDir, "session_start").catch(
			() => undefined,
		);
		return 0;
	}
	if (args.kind === "session-start") {
		const decision = await decideSessionStart(deps, args);
		if (decision.result !== "send")
			return refuse(
				decision,
				deps,
				await contextFields(decision, deps, args.agent),
			);
		return permit(
			decision,
			decision.repository ? [decision.repository] : [],
			deps,
			args.agent,
			true,
		);
	}
	// 開始の後のhookでも、保留に判定を当て直す。送らないと決めたsessionのhookも、ここを通る。`Stop`の送信（`--work-state`）
	// だけが、`send`になった保留も送る。
	if (args.kind === "work") {
		await releaseHeldSilently(deps);
		return deliverCommand(args, deps);
	}
	await reapplyHeldSilently(deps);
	const decision = await readSessionStartDecision(deps, args);
	const workspaceId = decision?.workspaceId;
	if (args.kind === "unauthorized") {
		// 開始時に送ると決めたsessionのWorkspaceだけを対象にする。hookが渡す値でWorkspaceを選ばせない。
		if (decision?.result === "send" && workspaceId !== undefined)
			await rejectCopy(deps.homeDir, workspaceId);
		return 0;
	}
	if (decision?.result !== "send" || workspaceId === undefined)
		return refuse(
			decision,
			deps,
			decision === undefined
				? undefined
				: await contextFields(decision, deps, args.agent),
		);
	const repositories = await allowedLocations(
		deps,
		{ ...args, workspaceId },
		args.repositories,
	);
	return permit(decision, repositories, deps, args.agent);
}
